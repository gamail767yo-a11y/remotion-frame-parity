import {AbsoluteFill,useCurrentFrame,useRemotionEnvironment} from 'remotion';
export const subtleVideo={width:160,height:90,fps:24,durationInFrames:10} as const;
/** Synthetic isolated difference; not a reimplementation or reproduction of an upstream mask. */
export default function SubtleCard(){
 const frame=useCurrentFrame(),environment=useRemotionEnvironment();
 const red=(environment.isRendering||environment.isClientSideRendering)&&frame>=8?83:80;
 return <AbsoluteFill style={{backgroundColor:'rgb(23,32,46)'}}>
  <div style={{position:'absolute',left:72,top:39,width:16,height:12,backgroundColor:'rgb('+red+',102,125)'}}/>
 </AbsoluteFill>;
}

