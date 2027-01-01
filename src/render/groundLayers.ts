/**
 * Flat things that lie on the ground, and how high each lies over it, in metres. Where two overlap, the higher one
 * shows. Draw each with a material from `lieOnGround` (nodes/shared.ts), which raises them all alike with distance, so
 * that this order holds from every angle and in every depth mode. Polygon offset can't do that: it grows with the
 * slope, which hid hedges behind the garden they stand in, and it does nothing on logarithmic depth.
 */
export const ON_GROUND = {
  /** The landing ground of an aerodrome. */
  grass: 0.05,
  /** The landing T on it. */
  landingMark: 0.08,
  /** A town's lanes, streets and squares. Garden plots lie between `grass` and this. */
  lane: 0.12,
  /** Roads between places. */
  road: 0.12,
  /** Where such a road crosses a town: the town's ground over its edges, then the street. */
  verge: 0.2,
  townRoad: 0.24,
  /** Bomb craters lie on all of them. */
  crater: 0.3,
} as const;

/**
 * Added to those heights, in metres per metre of distance to the eye. Far terrain is drawn with coarse triangles, which
 * stand above the true ground here and there: at 3 km by 6 cm at 99 in 100 places along the roads and in the towns. This
 * gives 60 cm there, yet hides under a quarter of a pixel (1080 lines, 55°) of what stands on the layer, from any angle.
 */
export const GROUND_LIFT = 0.0002;
