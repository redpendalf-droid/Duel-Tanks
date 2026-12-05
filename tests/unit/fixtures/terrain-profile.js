/**
 * Real heightfield profile sampled from the generated sector along z = 0:
 * 0.5 world units per entry, starting at x = -54.
 *
 * The walkability limits in `MOVE` were tuned against exactly these numbers, so
 * this fixture is the regression guard for "the terrain is actually drivable".
 * Regenerate it from the Terrain raw height if the heightfield ever changes.
 */
export const PROFILE_START_X = -54;
export const PROFILE_STEP_X = 0.5;
export const PROFILE_HEIGHTS = Object.freeze([
  3.853, 3.739, 3.650, 3.580, 3.520, 3.463,
  3.403, 3.332, 3.244, 3.142, 3.157, 3.393,
  3.812, 4.374, 5.029, 5.721, 6.390, 6.964,
  7.369, 7.530, 7.545, 7.558, 7.568, 7.578,
  7.585, 7.592, 7.598, 7.602, 7.608, 7.615,
  7.625, 7.638, 7.646, 7.653, 7.661, 7.673,
  7.691, 7.717, 7.646, 7.413, 7.074, 6.678,
  6.272, 5.899, 5.597, 5.402, 5.350, 5.453,
  5.637, 5.815, 5.974, 6.111, 6.223, 6.304,
  6.355, 6.386, 6.395, 6.385, 6.360, 6.323,
  6.279, 6.231, 6.184, 6.141, 6.098, 6.053,
  6.008, 5.963, 5.919, 5.883, 5.858, 5.843,
  5.837, 5.845, 5.867, 5.904,
]);
