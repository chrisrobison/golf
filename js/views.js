// Fixed camera positions shared by the graphics showcase and tools/screenshot.mjs, so before-and-after
// images are taken from the same places. Positions are in course units.
// cam: [eye x, eye y, height above ground], [target x, target y, height above ground]
export const VIEWS = {
  forest: { hole: 2, cam: [[-20, 185, 6], [-90, 260, 6]], label: 'Forested area' },
  island: { hole: 4, cam: [[-38, 60, 24], [2, 142, 0]], label: 'Island green' },
  water: { hole: 1, cam: [[-30, 45, 3.5], [8, 130, 0]], label: 'Water hazard' },
  bunker: { hole: 0, cam: [[-9, 229, 3.2], [-23, 246, 0]], label: 'Sand bunker' },
  turf: { hole: 0, cam: [[11, 180, 1.4], [20, 200, 0]], label: 'Turf close-up' },
  greenside: { hole: 0, cam: [[20, 362, 2.2], [2, 385, 0]], label: 'Greenside' },
};
