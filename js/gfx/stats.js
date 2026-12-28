// Draw-call and triangle counters, and GPU frame time where the timer extension exists.

// wraps the context's draw methods once; returns the counter object they add to
export function countDraws(gl) {
  if (gl.__frameStats) return gl.__frameStats;
  const stats = (gl.__frameStats = { draws: 0, triangles: 0 });
  const add = (mode, n, instances) => {
    stats.draws++;
    stats.triangles += (mode === gl.TRIANGLES ? n / 3 : mode === gl.TRIANGLE_STRIP ? Math.max(0, n - 2) : 0) * instances;
  };
  for (const [name, count, instances] of [['drawArrays', 2, null], ['drawElements', 1, null], ['drawArraysInstanced', 2, 3], ['drawElementsInstanced', 1, 4]]) {
    const draw = gl[name];
    gl[name] = (...args) => {
      add(args[0], args[count], instances === null ? 1 : args[instances]);
      return draw.apply(gl, args);
    };
  }
  return stats;
}

export class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.on = false; // queries are only issued while the diagnostics panel is open
    this.pending = [];
    this.ms = null;
  }

  begin() {
    if (!this.on || !this.ext || this.active || this.pending.length > 3) return;
    this.active = this.gl.createQuery();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.active);
  }

  end() {
    const gl = this.gl;
    if (this.active) {
      gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.pending.push(this.active);
      this.active = null;
    }
    while (this.pending.length && gl.getQueryParameter(this.pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.pending.shift();
      if (!gl.getParameter(this.ext.GPU_DISJOINT_EXT)) this.ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q);
    }
  }

  dispose() {
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending = [];
  }
}
