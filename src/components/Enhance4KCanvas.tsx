import { useEffect, useRef } from 'react';

interface Enhance4KCanvasProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  active: boolean;
  splitCompare?: boolean;
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_split;
varying vec2 v_uv;

void main() {
  vec3 c = texture2D(u_tex, v_uv).rgb;
  if (u_split > 0.0 && v_uv.x < 0.5) {
    gl_FragColor = vec4(c, 1.0);
    return;
  }

  vec3 n = texture2D(u_tex, v_uv + vec2(0.0, -u_texel.y)).rgb;
  vec3 s = texture2D(u_tex, v_uv + vec2(0.0,  u_texel.y)).rgb;
  vec3 e = texture2D(u_tex, v_uv + vec2( u_texel.x, 0.0)).rgb;
  vec3 w = texture2D(u_tex, v_uv + vec2(-u_texel.x, 0.0)).rgb;

  // Edge-preserving contrast-adaptive sharpening (CAS-style)
  vec3 avg = (n + s + e + w) * 0.25;
  vec3 detail = c - avg;
  float edge = clamp(length(detail) * 3.0, 0.0, 1.0);
  vec3 sharp = clamp(c + detail * mix(0.25, 0.68, edge), 0.0, 1.0);

  // Subtle local contrast & richness boost
  sharp = clamp((sharp - 0.5) * 1.04 + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(sharp, 1.0);
}
`;

export function Enhance4KCanvas({
  videoRef,
  active,
  splitCompare = false,
}: Enhance4KCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;

    const gl = canvas.getContext('webgl', { preserveDrawingBuffer: false });
    if (!gl) return;

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );

    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const texelLoc = gl.getUniformLocation(prog, 'u_texel');
    const splitLoc = gl.getUniformLocation(prog, 'u_split');

    let rafId = 0;
    const render = () => {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0, 0, w, h);
        }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        gl.uniform2f(texelLoc, 1 / w, 1 / h);
        gl.uniform1f(splitLoc, splitCompare ? 1.0 : 0.0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      gl.deleteTexture(tex);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    };
  }, [active, splitCompare, videoRef]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 h-full w-full object-contain"
    />
  );
}
