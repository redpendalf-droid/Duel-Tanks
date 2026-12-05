/**
 * @typedef {object} BoardState
 * @property {{revision: number, craterCount: number, moundCount: number}} terrain
 * @property {{id: string, position: {x: number, y: number, z: number}, facing: number, alive: boolean, health: number}[]} tanks
 * @property {object[]} hazards
 * @property {{player: number, enemy: number}} score
 * @property {number} volley
 * @property {Record<string, {id: string, uses: number | 'unlimited'}[]>} hands
 */

/** Returns a detached, serializable snapshot of the live board. @returns {BoardState} */
export function snapshotBoard({ terrain, tanks, hazards, scores, volleyIndex }) {
  return {
    terrain: {
      revision: terrain.revision,
      craterCount: terrain.craterCount,
      moundCount: terrain.moundCount,
      voidColumns: terrain.volume?.columns.size ?? 0,
      wallCount: terrain.volume?.walls.length ?? 0,
    },
    tanks: tanks.map((tank) => ({
      id: tank.id,
      position: { x: tank.model.position.x, y: tank.model.position.y, z: tank.model.position.z },
      facing: tank.facingSign,
      alive: tank.alive,
      health: tank.health,
      buried: Boolean(tank.buried),
      inTunnel: Boolean(tank.inTunnel),
      canFire: tank.canFire ?? tank.alive,
    })),
    hazards: hazards.state(),
    score: { ...scores },
    volley: volleyIndex,
    hands: Object.fromEntries(tanks.map((tank) => [
      tank.id,
      tank.hand.map((id) => ({
        id,
        uses: tank.inventory[id] === Infinity ? 'unlimited' : (tank.inventory[id] ?? 0),
      })),
    ])),
  };
}
