/* ==========================================================================
   Zero Cost AI Dating — the words the image model is given

   Built from two lists in this folder and nothing else: how the companion
   looks (companions.json) and the scene (shots.js). The first portrait is made
   from words alone. Every later photo is made from that portrait, passed to
   the model as a picture, with the same description beside it, which is what
   keeps the face the same.
   ========================================================================== */
'use strict';

const COMPANIONS = require('./companions.json').companions;

const REAL = 'Photorealistic candid photograph, natural skin texture with pores and small imperfections, natural colours, no text, no watermark, one person only.';

const FRAMING = {
  head: 'Head-and-shoulders portrait, face large and sharp, looking at the camera, 85mm lens, shallow depth of field.',
  full: 'Full-length photo showing the whole body from head to shoes with some space around it, 50mm lens, face in focus and clearly visible.',
  action: 'Wide action photo with the whole body in frame, fast shutter, 35mm lens, face in focus, turned towards the camera and clearly visible.'
};

/** The first portrait of a companion, from words alone. */
function portraitPrompt(uid) {
  const c = COMPANIONS[uid];
  if (!c) throw new Error('No companion called ' + uid);
  return [FRAMING.head, 'A ' + c.look + ', ' + c.face + ', wearing ' + c.wears + ', ' + c.at + '.', REAL].join(' ');
}

/** Every later photo, made from the first portrait. */
function scenePrompt(uid, scene) {
  const c = COMPANIONS[uid];
  if (!c) throw new Error('No companion called ' + uid);
  return [
    'The exact same person as in the reference photo: a ' + c.look + '.',
    'Keep the face, bone structure, eyes, nose, mouth, skin tone, hair, facial hair, glasses and body build identical to the reference. Change only the clothes, the pose and the place.',
    'New photo: ' + scene.scene + '.',
    FRAMING[scene.shot], REAL
  ].join(' ');
}

module.exports = { COMPANIONS, portraitPrompt, scenePrompt };
