import { Composition, registerRoot } from 'remotion';
import ProofCard, { video } from './ProofCard.tsx';
import SubtleCard,{subtleVideo} from './SubtleCard.tsx';

export const FrameProofExampleRoot = () => (
  <>
    <Composition id="SubtleCard" component={SubtleCard} {...subtleVideo} />
    <Composition id="MatchingCard" component={ProofCard} {...video} defaultProps={{ variant: 'match' }} />
    <Composition id="DriftCard" component={ProofCard} {...video} defaultProps={{ variant: 'drift' }} />
  </>
);

registerRoot(FrameProofExampleRoot);
