import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../drawing/geometry.js';
import { TileCache } from '../raster/cache.js';
import { coveringTiles, rasterLevel } from '../raster/grid.js';
import { RasterQueue } from '../raster/queue.js';
import { compareSamples } from '../observe/trial.js';
import { paintObjects } from '../raster/ink.js';

test('tile boundaries are exclusive at the viewport bottom and right', () => {
  const paper = box(0, 0, 512, 512);
  const task = coveringTiles(box(-40, -10, 296, 266), paper, 0.5, 4);
  assert.deepEqual(task.map(item => item.key), ['4/0.5/0/0']);
  assert.equal(task[0].bytes, 128 * 128 * 4);
  assert.equal(rasterLevel(0.45, 2), 1);
});

test('cache evicts the least recently used surfaces and frees them once', () => {
  const released = [];
  const cache = new TileCache(12);
  const task = key => ({ key, bytes: 6 });
  for (const key of ['a', 'b']) {
    cache.retain(task(key), { release: () => released.push(key) });
  }
  assert.equal(cache.lookup('a').key, 'a');
  cache.retain(task('c'), { release: () => released.push('c') });
  assert.deepEqual(released, ['b']);
  assert.equal(cache.report().peak, 12);
  cache.resizeBudget(6);
  assert.deepEqual(released, ['b', 'a']);
  cache.clear();
  assert.equal(cache.bytes, 0);
  assert.deepEqual(released, ['b', 'a', 'c']);
});

test('new viewport requests preserve distinct tile coordinates and mark origin', () => {
  const cache = new TileCache(8);
  const queue = new RasterQueue();
  queue.reconcile([{ key: 'old' }, { key: 'shared' }], cache);
  queue.reconcile([{ key: 'shared' }, { key: 'new' }], cache);
  const work = queue.take(20);
  assert.deepEqual(work.map(item => [item.task.key, item.current]).sort(), [
    ['new', true], ['old', false], ['shared', true]
  ]);
});

test('trials reject distinct drawings and repeated frame references', () => {
  assert.equal(compareSamples(null, null).status, 'waiting');
  assert.equal(compareSamples({ drawing: 'a', frame: 4 }, { drawing: 'b', frame: 4 }).notes.length, 2);
});

function recordingContext(width, height, log) {
  const state = { alpha: 1 };
  const context = {
    canvas: { width, height },
    globalAlpha: 1,
    getTransform: () => null,
    setTransform: () => {},
    save() { log.push(['save', state.alpha]); },
    restore() { log.push(['restore', state.alpha]); },
    clearRect() { log.push(['clear', state.alpha]); },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    setLineDash() {},
    fill() { log.push(['fill', state.alpha]); },
    stroke() { log.push(['stroke', state.alpha]); },
    fillText() { log.push(['text', state.alpha]); },
    drawImage(source) { log.push(['drawImage', state.alpha, source.width, source.height]); }
  };
  Object.defineProperty(context, 'globalAlpha', {
    get: () => state.alpha,
    set: value => {
      state.alpha = value;
      log.push(['alpha', value]);
    }
  });
  return context;
}

test('a translucent layer composites once, so same-layer crossings keep single ink', () => {
  const log = [];
  const target = recordingContext(40, 40, log);
  const layers = new Map([
    ['review', { id: 'review', ink: '#b64a27', visible: true, opacity: 0.5 }],
    ['structure', { id: 'structure', ink: '#26343b', visible: true, opacity: 1 }]
  ]);
  const objects = [
    { id: 'a', layer: 'review', kind: 'path', points: [{ x: 0, y: 0 }, { x: 30, y: 30 }], width: 8, bounds: box(0, 0, 30, 30) },
    { id: 'b', layer: 'review', kind: 'path', points: [{ x: 0, y: 30 }, { x: 30, y: 0 }], width: 8, bounds: box(0, 0, 30, 30) },
    { id: 'c', layer: 'structure', kind: 'path', points: [{ x: 0, y: 15 }, { x: 30, y: 15 }], width: 2, bounds: box(0, 0, 30, 15) }
  ];
  const buffers = [];
  const painted = paintObjects(target, objects, layers, {
    createBuffer: (width, height) => {
      const context = recordingContext(width, height, log);
      const buffer = { canvas: { width, height }, context };
      buffers.push(buffer);
      return buffer;
    }
  });
  assert.equal(painted, 3);
  assert.equal(buffers.length, 1);
  assert.ok(buffers[0].canvas.width <= 40 && buffers[0].canvas.height <= 40);
  const bufferStrokes = log.filter(entry => entry[0] === 'stroke');
  assert.equal(bufferStrokes.length, 3);
  assert.ok(bufferStrokes.every(entry => entry[1] === 1), 'layer buffer paints each stroke at full ink');
  const composites = log.filter(entry => entry[0] === 'drawImage');
  assert.equal(composites.length, 1);
  assert.equal(composites[0][1], 0.5, 'one composite at the layer opacity');
  assert.equal(composites[0][2], buffers[0].canvas.width);
  const directStrokes = log.filter(entry => entry[0] === 'alpha' && entry[1] === 1);
  assert.ok(directStrokes.length >= 1);
});
