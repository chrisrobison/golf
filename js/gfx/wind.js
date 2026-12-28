// One wind for everything that moves. The GLSL chunk needs vnoise (NOISE or COMMON) before it.
export const windGL = (wind) => [wind.x, -wind.y]; // plan m/s → GL xz

export const WIND_GLSL = /* glsl */ `
uniform vec2 uWind;                  // GL xz, m/s
vec2 windDir() { float s = length(uWind); return s > 0.01 ? uWind / s : vec2(1.0, 0.0); }
float windSpeed() { return min(length(uWind), 9.0); }
// gusts 0..1 travelling downwind across the ground
float windGust(vec2 p, float t) { return vnoise(p * 0.16 - windDir() * t * (0.6 + length(uWind) * 0.25)); }
`;
