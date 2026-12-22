import { AbsoluteFill, useCurrentFrame, useRemotionEnvironment } from 'remotion';

export const video = {
  width: 480,
  height: 270,
  fps: 24,
  durationInFrames: 24,
} as const;

export type CardProps = {
  variant?: 'match' | 'drift';
};

export type Scene = {
  cursorX: number;
  meterWidth: number;
  panelColor: string;
  showBadge: boolean;
};

export const normalPanel = '#003934';
export const driftPanel = '#652c28';
export const driftStart = 12;

export function sceneFor(frame: number, variant: CardProps['variant'], isRendering: boolean): Scene {
  // The mismatch is deliberately injected into our fixture, not a remotion/webgl bug.
  const drift = variant === 'drift' && isRendering && frame >= driftStart;
  return {
    cursorX: 78 + frame * 5,
    meterWidth: 24 + frame * 6,
    panelColor: drift ? driftPanel : normalPanel,
    showBadge: !drift,
  };
}

export function SceneGraphic({ scene }: { scene: Scene }) {
  return (
    <svg viewBox="0 0 480 270" width="100%" height="100%" aria-label="Abstract render proof card" role="img">
      <rect width="480" height="270" fill="#071429" />
      <rect x="24" y="25" width="432" height="220" rx="17" fill="#0f2037" stroke="#2c4661" />
      <rect x="43" y="42" width="35" height="4" rx="2" fill="#70e5d2" />
      <rect x="84" y="42" width="19" height="4" rx="2" fill="#8da4bd" />
      <rect x="43" y="60" width="237" height="152" rx="12" fill="#142b46" />
      <path d="M62 175H259 M62 142H259 M62 109H259 M62 77H259" stroke="#2b4664" />
      <path d="M78 174L110 155L143 165L174 118L205 137L245 92" fill="none" stroke="#70e5d2"
        strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d={`M${scene.cursorX} 71V181`} stroke="#cbeff4" strokeWidth="1" opacity=".65" />
      <rect x="61" y="190" width="201" height="7" rx="3" fill="#0f2037" />
      <rect x="61" y="190" width={scene.meterWidth} height="7" rx="3" fill="#70e5d2" />
      <rect x="300" y="60" width="132" height="152" rx="12" fill={scene.panelColor} data-proof-panel="" />
      <circle cx="366" cy="125" r="35" fill="none" stroke="#d5e5da" strokeWidth="2" />
      <path d="M360 124l5 6 10-12" fill="none" stroke="#d5e5da" strokeWidth="3" strokeLinecap="round" />
      {scene.showBadge ? (
        <g fill="#9de0c6" data-proof-badge="">
          <rect x="339" y="175" width="54" height="4" rx="2" />
          <rect x="349" y="184" width="34" height="4" rx="2" />
          <rect x="356" y="193" width="20" height="4" rx="2" />
        </g>
      ) : null}
      <rect x="43" y="225" width="105" height="4" rx="2" fill="#324b66" />
      <rect x="389" y="225" width="43" height="4" rx="2" fill="#324b66" />
    </svg>
  );
}

export default function ProofCard({ variant = 'match' }: CardProps) {
  const frame = useCurrentFrame();
  const { isRendering, isClientSideRendering } = useRemotionEnvironment();
  return (
    <AbsoluteFill style={{ backgroundColor: '#071429' }}>
      <SceneGraphic scene={sceneFor(frame, variant, isRendering || isClientSideRendering)} />
    </AbsoluteFill>
  );
}
