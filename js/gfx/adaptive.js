// Adaptive quality: watches frame intervals and walks a ladder of cheaper settings, with hysteresis.
// Pure, so it is tested in Node. It only changes how a frame is drawn, never game time.

export const LADDER = [
  { scale: 1 },
  { scale: 0.85 },
  { scale: 0.72 },
  { scale: 0.6 },
  { scale: 0.6, post: false },
  { scale: 0.5, post: false, reflections: false },
  { scale: 0.5, post: false, reflections: false, grass: 0.4 },
];

const SLOW = 1.2, OK = 1.08, DOWN_AFTER = 1500, UP_AFTER = 6000, MAX_WAIT = 96000;

export class Governor {
  constructor(targetMs = 16.7) {
    this.target = targetMs;
    this.level = 0;
    this.upAfter = UP_AFTER;
    this.reset();
  }

  reset() {
    this.avg = null;
    this.slow = this.good = 0;
    this.sinceUp = Infinity;
  }

  get state() { return LADDER[this.level]; }

  // ms: time since the previous frame. Returns true when the level changed.
  sample(ms) {
    if (!(ms > 0) || ms > 4000) return false; // a hidden tab says nothing about rendering cost
    ms = Math.min(ms, 400);                   // and one stall must not count as sustained slowness
    this.avg = this.avg === null ? ms : this.avg + (ms - this.avg) * 0.08;
    this.sinceUp += ms;
    this.slow = this.avg > this.target * SLOW ? this.slow + ms : 0;
    this.good = this.avg <= this.target * OK ? this.good + ms : 0;
    if (this.slow >= DOWN_AFTER && this.level < LADDER.length - 1) {
      // having just stepped up and failed, wait longer before trying again
      this.upAfter = this.sinceUp < 8000 ? Math.min(MAX_WAIT, this.upAfter * 2) : UP_AFTER;
      this.level++;
    } else if (this.good >= this.upAfter && this.level > 0) {
      this.level--;
      this.sinceUp = 0;
    } else return false;
    this.avg = null;
    this.slow = this.good = 0;
    return true;
  }
}
