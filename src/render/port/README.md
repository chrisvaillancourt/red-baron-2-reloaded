# Materials waiting for the port (step 2 of docs/visuals.md)

The terrain, cloud shadows and post effects are done (terrain/terrainNodeMaterial.ts, cloudShadowNodes.ts,
post/postFx.ts), and so are the surface materials, in their callers' files.

Each file here builds the nearest plain node material for one of today's GLSL materials, so the game draws on
`WebGPURenderer` before the port is done. Each is marked `// PORT:` with what it lacks. Porting one means
rewriting that file (and deleting the GLSL it replaces in the file named there); the callers keep the same
function and the same `uniforms` record, so nothing outside the file has to change.

- Uniform records are TSL `uniform()` nodes handed out under today's names: a caller's `u.x.value = …` works on both.
- Haze: call `applyHaze(color, viewDistance)` from `../haze` in the material's output, or leave `fog: true` and
  let `scene.fogNode` do it. Never mix a fog color in display space: the scene is linear until the end.
- Today's GLSL is in git (`git show feat/visuals-ambition:<path>`) and, until its port lands, in the file
  that calls the placeholder.
