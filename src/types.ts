export interface Tolerance {
  threshold: number;
  max_changed_ratio: number;
  max_channel_delta?: number;
}

export interface Config {
  schema_version: 1;
  entry: string;
  preview_entry: string;
  composition_id: string;
  frames: number[];
  input_props: Record<string, unknown>;
  tolerance: Tolerance;
  timeout_ms: number;
  web_metadata?: { width:number;height:number;fps:number;duration_in_frames:number };
}
