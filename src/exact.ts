import { PNG } from 'pngjs';

export type DeltaPoint = {
  x: number; y: number; channel: 'R' | 'G' | 'B' | 'A'; preview: number; export: number;
};
export type ExactDelta = {
  different_pixels: number; max_channel_delta: number;
  bounds: { x: number; y: number; width: number; height: number } | null;
  peak: DeltaPoint | null;
};
const channels = ['R', 'G', 'B', 'A'] as const;

/** Exact evidence about decoded, byte-valued RGBA. No color perception or pixel tolerance here. */
export function inspectExactRGBA(a: Uint8Array, b: Uint8Array, width: number, height: number): ExactDelta {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      !Number.isSafeInteger(width * height * 4) || a.length !== width * height * 4 || b.length !== a.length) {
    throw new RangeError('Decoded frame dimensions do not match RGBA data.');
  }
  let count = 0, max = 0, peak: DeltaPoint | null = null;
  let left = width, top = height, right = -1, bottom = -1;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] === b[i] && a[i+1] === b[i+1] && a[i+2] === b[i+2] && a[i+3] === b[i+3]) continue;
    const sample = i / 4, x = sample % width, y = Math.floor(sample / width);
    count++;
    left = Math.min(left,x); top = Math.min(top,y); right = Math.max(right,x); bottom = Math.max(bottom,y);
    for (let c = 0; c < 4; c++) {
      const level = Math.abs(a[i+c] - b[i+c]);
      if (level > max) {
        max = level;
        peak = {x,y,channel:channels[c],preview:a[i+c],export:b[i+c]};
      }
    }
  }
  return {
    different_pixels: count, max_channel_delta: max,
    bounds: count ? {x:left,y:top,width:right-left+1,height:bottom-top+1} : null,
    peak,
  };
}

const RADIUS = 4;
const ZOOM = 12;
const DIVIDER = 2;

/** Three equal neighborhoods: decoded pixels on a checkerboard, then amplified max-channel delta. */
export function buildDeltaZoom(a: PNG,b:PNG,peak: DeltaPoint): Buffer {
  const x0=Math.max(0,peak.x-RADIUS), x1=Math.min(a.width-1,peak.x+RADIUS);
  const y0=Math.max(0,peak.y-RADIUS), y1=Math.min(a.height-1,peak.y+RADIUS);
  const tileWidth=(x1-x0+1)*ZOOM, tileHeight=(y1-y0+1)*ZOOM;
  const result=new PNG({width:tileWidth*3+2*DIVIDER,height:tileHeight});
  for (let y=0;y<tileHeight;y++) {
    for (let x=0;x<result.width;x++) {
      const to=(y*result.width+x)*4;
      const tile=Math.floor(x/(tileWidth+DIVIDER)), at=x%(tileWidth+DIVIDER);
      if (at >= tileWidth) {
        result.data[to]=result.data[to+1]=result.data[to+2]=28; result.data[to+3]=255;
        continue;
      }
      const sx=x0+Math.floor(at/ZOOM), sy=y0+Math.floor(y/ZOOM);
      const from=(sy*a.width+sx)*4;
      if (tile===2) {
        let delta=0;
        for(let c=0;c<4;c++) delta=Math.max(delta,Math.abs(a.data[from+c]-b.data[from+c]));
        const level=Math.min(255,delta*32);
        result.data[to]=level; result.data[to+1]=Math.round(level*0.67); result.data[to+2]=Math.round(level*0.29);
      } else {
        const source=tile===0?a.data:b.data;
        const alpha=source[from+3]/255, check=(sx+sy)%2?210:245;
        for(let c=0;c<3;c++) result.data[to+c]=Math.round(source[from+c]*alpha+check*(1-alpha));
      }
      result.data[to+3]=255;
    }
  }
  return PNG.sync.write(result);
}

