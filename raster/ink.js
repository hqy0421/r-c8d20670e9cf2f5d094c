export const PAPER_COLOR = '#faf8ef';

function applyStroke(context, object) {
  context.lineWidth = object.width ?? 1;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.setLineDash(object.dash ?? []);
}

function beginPath(context, object) {
  context.beginPath();
  if (object.kind === 'circle') {
    context.arc(object.x, object.y, object.radius, 0, 2 * Math.PI);
  } else {
    const [first, ...rest] = object.points;
    context.moveTo(first.x, first.y);
    for (const { x, y } of rest) {
      context.lineTo(x, y);
    }
    if (object.closed) {
      context.closePath();
    }
  }
}

export function drawObject(context, object, layer, opacity = layer.opacity) {
  const ink = object.ink ?? layer.ink;
  context.globalAlpha = opacity;
  if (object.kind === 'label') {
    context.font = object.fontSize + 'px ui-monospace, monospace';
    context.fillStyle = ink;
    context.fillText(object.text, object.x, object.y);
    return;
  }
  beginPath(context, object);
  if (object.fill) {
    context.fillStyle = object.fill;
    context.fill();
  }
  applyStroke(context, object);
  context.strokeStyle = ink;
  context.stroke();
}

export function layerPaintGroups(objects, layers) {
  const groups = [];
  const buckets = new Map();
  for (const [id, layer] of layers) {
    if (!layer.visible || !(layer.opacity > 0)) {
      continue;
    }
    const group = { id, layer, objects: [] };
    buckets.set(id, group);
    groups.push(group);
  }
  for (const object of objects) {
    buckets.get(object.layer)?.objects.push(object);
  }
  return groups.filter(group => group.objects.length > 0);
}

function createScratch(width, height) {
  let canvas;
  if (typeof OffscreenCanvas === 'function') {
    canvas = new OffscreenCanvas(width, height);
  } else {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext('2d', { alpha: true });
  if (!context) {
    throw new Error('浏览器无法分配图层叠印缓冲');
  }
  return { canvas, context };
}

function unionBounds(objects) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const object of objects) {
    const pad = (object.width ?? 0) / 2 + 3;
    left = Math.min(left, object.bounds.x - pad);
    top = Math.min(top, object.bounds.y - pad);
    right = Math.max(right, object.bounds.x + object.bounds.width + pad);
    bottom = Math.max(bottom, object.bounds.y + object.bounds.height + pad);
  }
  return { left, top, right, bottom };
}

function deviceBounds(bounds, transform, width, height) {
  if (!transform) {
    return {
      x: Math.max(0, Math.floor(bounds.left)),
      y: Math.max(0, Math.floor(bounds.top)),
      width: Math.ceil(Math.min(width, bounds.right)) - Math.max(0, Math.floor(bounds.left)),
      height: Math.ceil(Math.min(height, bounds.bottom)) - Math.max(0, Math.floor(bounds.top))
    };
  }
  const points = [
    [bounds.left, bounds.top],
    [bounds.right, bounds.top],
    [bounds.left, bounds.bottom],
    [bounds.right, bounds.bottom]
  ];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [x, y] of points) {
    const dx = transform.a * x + transform.c * y + transform.e;
    const dy = transform.b * x + transform.d * y + transform.f;
    left = Math.min(left, dx);
    right = Math.max(right, dx);
    top = Math.min(top, dy);
    bottom = Math.max(bottom, dy);
  }
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  return {
    x,
    y,
    width: Math.ceil(Math.min(width, right)) - x,
    height: Math.ceil(Math.min(height, bottom)) - y
  };
}

function paintGroup(context, group, options) {
  const width = Math.max(1, Math.round(context.canvas.width));
  const height = Math.max(1, Math.round(context.canvas.height));
  const transform = typeof context.getTransform === 'function' ? context.getTransform() : null;
  const region = deviceBounds(unionBounds(group.objects), transform, width, height);
  if (region.width <= 0 || region.height <= 0) {
    return;
  }
  const scratch = options.createBuffer
    ? options.createBuffer(region.width, region.height)
    : createScratch(region.width, region.height);
  const buffer = scratch.context ?? scratch;
  const source = scratch.canvas ?? buffer.canvas;
  if (typeof buffer.setTransform === 'function') {
    buffer.setTransform(1, 0, 0, 1, 0, 0);
  }
  buffer.clearRect(0, 0, region.width, region.height);
  buffer.save();
  if (typeof buffer.setTransform === 'function') {
    if (transform) {
      buffer.setTransform(transform.a, transform.b, transform.c, transform.d,
        transform.e - region.x, transform.f - region.y);
    } else {
      buffer.setTransform(1, 0, 0, 1, -region.x, -region.y);
    }
  }
  for (const object of group.objects) {
    drawObject(buffer, object, group.layer, 1);
  }
  buffer.restore();
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = group.layer.opacity;
  context.drawImage(source, region.x, region.y);
  context.restore();
}

export function paintObjects(context, objects, layers, options = {}) {
  let painted = 0;
  context.save();
  try {
    for (const group of layerPaintGroups(objects, layers)) {
      if (group.layer.opacity >= 1) {
        for (const object of group.objects) {
          drawObject(context, object, group.layer, 1);
          painted += 1;
        }
      } else {
        paintGroup(context, group, options);
        painted += group.objects.length;
      }
    }
  } finally {
    context.restore();
  }
  return painted;
}

export function paintTile(surface, task, drawing, options = {}) {
  const { context } = surface;
  const { level, bounds } = task;
  context.setTransform(level, 0, 0, level, -bounds.x * level, -bounds.y * level);
  const objects = drawing.index.candidates(bounds);
  return paintObjects(context, objects, drawing.layers, options);
}
