import { test } from 'node:test';
import assert from 'node:assert/strict';
import { photoMode, thumbUrl, OBJECT_FITS, IMAGE_DEFAULTS } from '../../app/ui/js/views/photo.js';

test('photoMode: defaults are cover + black (the pre-setting behaviour)', () => {
  assert.deepEqual(photoMode({}, undefined), { fit: 'cover', letterbox: 'black', boxed: false });
  assert.deepEqual(photoMode(undefined, {}), { fit: 'cover', letterbox: 'black', boxed: false });
});

test('photoMode: the global settings apply when the card says nothing', () => {
  assert.deepEqual(photoMode({}, { fit: 'contain', letterbox: 'blur' }), { fit: 'contain', letterbox: 'blur', boxed: true });
});

test('photoMode: card options override the global settings', () => {
  const global = { fit: 'contain', letterbox: 'blur' };
  assert.deepEqual(photoMode({ fit: 'cover' }, global), { fit: 'cover', letterbox: 'blur', boxed: false });
  assert.deepEqual(photoMode({ letterbox: 'transparent' }, global), { fit: 'contain', letterbox: 'transparent', boxed: true });
  assert.deepEqual(photoMode({ fit: 'contain', letterbox: 'black' }, { fit: 'cover', letterbox: 'blur' }),
    { fit: 'contain', letterbox: 'black', boxed: true });
});

test('photoMode: unknown values fall through to the next level, then the default', () => {
  assert.deepEqual(photoMode({ fit: 'stretch', letterbox: 'pink' }, { fit: 'contain', letterbox: 'transparent' }),
    { fit: 'contain', letterbox: 'transparent', boxed: true });
  assert.deepEqual(photoMode({ fit: 'stretch' }, { fit: 42, letterbox: null }), { fit: 'cover', letterbox: 'black', boxed: false });
});

test('photoMode for the image view: any object-fit, v0 defaults (contain, no fill), no globals', () => {
  assert.equal(photoMode({ fit: 'fill' }, {}).fit, 'cover'); // slideshow: cover|contain only
  const img = (o) => photoMode(o, null, OBJECT_FITS, IMAGE_DEFAULTS);
  assert.deepEqual(img({}), { fit: 'contain', letterbox: 'none', boxed: true });
  assert.deepEqual(img({ fit: 'fill' }), { fit: 'fill', letterbox: 'none', boxed: false });
  assert.deepEqual(img({ fit: 'scale-down', letterbox: 'blur' }), { fit: 'scale-down', letterbox: 'blur', boxed: true });
  assert.deepEqual(img({ fit: 'none', letterbox: 'pink' }), { fit: 'none', letterbox: 'none', boxed: true });
});

test('thumbUrl: album media gets ?size=thumb, other URLs are used as they are', () => {
  assert.equal(thumbUrl('/media/photos/a.jpg'), '/media/photos/a.jpg?size=thumb');
  assert.equal(thumbUrl('/media/photos/a.jpg?v=2'), '/media/photos/a.jpg?v=2&size=thumb');
  assert.equal(thumbUrl('/media/photos/a.jpg?size=screen'), '/media/photos/a.jpg?size=thumb');
  assert.equal(thumbUrl('https://cam.example/x.jpg'), 'https://cam.example/x.jpg');
  assert.equal(thumbUrl(''), '');
});
