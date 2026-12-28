// Sun and sky light for a course's "sky" settings. Pure functions; colours are linear RGB.
import { clamp, DEG } from '../math.js';

const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
const rgb = (v, d) => (Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === 'number' && isFinite(c)) ? v.map((c) => clamp(c, 0, 4)) : d);

export function sunElevationRad(sky) {
  return clamp(num(sky.sunElevation, 38), 8, 80) * DEG;
}

// direct sunlight: blue is absorbed fastest along the longer air path of a low sun
export function sunColor(sky) {
  const s = Math.sin(sunElevationRad(sky)) + 0.03;
  const tint = rgb(sky.sunColor, [1, 1, 1]);
  const k = [0.045, 0.085, 0.17];
  const intensity = 3.2 * clamp(num(sky.sunIntensity, 1), 0, 3);
  return k.map((c, i) => intensity * Math.exp(-c / s) * tint[i]);
}

export function lighting(sky) {
  const day = clamp((sunElevationRad(sky) / DEG - 8) / 35, 0, 1);
  // a low sun leaves most ground shaded or grazed: lift the sky fill and exposure so hazards stay readable
  const low = clamp((24 - sunElevationRad(sky) / DEG) / 16, 0, 1);
  // overcast: the sun mostly gives way to a bright, grey, shadowless sky
  const o = clamp(num(sky.overcast, 0), 0, 1);
  const fill = 0.75 + 0.25 * day + 0.9 * low;
  const cloudy = (clear, grey) => clear.map((c, i) => c * fill * (1 - o) + grey[i] * (0.75 + 0.25 * day + 0.4 * low) * o);
  return {
    sun: sunColor(sky).map((c) => c * (1 - 0.75 * o)),
    ambSky: cloudy([0.19, 0.29, 0.5], [0.52, 0.58, 0.68]), // cool fill from the blue sky
    ambGround: cloudy([0.095, 0.095, 0.055], [0.17, 0.17, 0.12]), // light bounced off the turf
    exposure: clamp(num(sky.exposure, 1), 0.25, 3) * (1 + 0.3 * low),
    warmth: 1 - day, // 0 at midday, 1 near the horizon
  };
}
