// Shader values for a hole's (already validated) mowing settings.
import { MOW_PATTERNS } from '../course.js';
import { DEG } from '../math.js';

export function mowUniforms(course, hole) {
  const m = hole.spec.mowing;
  const width = Math.max(2, m.width ?? 8); // metres; 8 m is the original stripe width
  return { mow: [MOW_PATTERNS.fairway.indexOf(m.fairway), width, MOW_PATTERNS.green.indexOf(m.green), 0], angle: m.angle * DEG };
}
