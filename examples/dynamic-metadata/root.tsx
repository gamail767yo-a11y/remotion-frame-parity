import { Composition, registerRoot } from 'remotion';
import DynamicCard, { initialProps, resolveDynamic } from './DynamicCard.tsx';

registerRoot(() => <Composition id="DynamicCard" component={DynamicCard}
  width={32} height={24} fps={30} durationInFrames={12}
  defaultProps={initialProps} calculateMetadata={({props}) => resolveDynamic(props)} />);
