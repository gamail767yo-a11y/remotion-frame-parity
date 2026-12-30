import { AbsoluteFill, useCurrentFrame, useRemotionEnvironment, useVideoConfig } from 'remotion';

export type DynamicProps = {
  layout: 'compact' | 'wide';
  palette: 'amber' | 'teal';
  resolvedColor: string;
  drift: boolean;
};
export const initialProps: DynamicProps = {
  layout: 'compact', palette: 'amber', resolvedColor: '#ff00ff', drift: false,
};

// Deliberately different from the static registration dimensions/default color.
export function resolveDynamic(props: DynamicProps) {
  return {
    width: props.layout === 'wide' ? 64 : 40,
    height: props.layout === 'wide' ? 40 : 32,
    fps: 24, durationInFrames: 7,
    props: {...props, resolvedColor: props.palette === 'teal' ? '#32c7b5' : '#ffb740'},
  };
}

export default function DynamicCard({resolvedColor,drift}: DynamicProps) {
  const frame = useCurrentFrame();
  const {width,height,durationInFrames} = useVideoConfig();
  const environment = useRemotionEnvironment();
  const last = frame === durationInFrames-1;
  const shifted = drift && last && environment.isRendering;
  return <AbsoluteFill style={{backgroundColor:'#101820'}}>
    <div style={{position:'absolute',width:8,height:8,left:width-16+(shifted?4:0),
      top:height-16,backgroundColor:resolvedColor}} />
    <div style={{position:'absolute',left:2,top:2,width:4,height:4,
      backgroundColor:last?'#f1f3a0':'#45515c'}} />
  </AbsoluteFill>;
}
