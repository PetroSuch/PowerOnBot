export type ScheduleTab = 'today' | 'tomorrow';

export interface NativePlatform {
  request(path: string, init?: RequestInit): Promise<Response>;
  token(prompt: boolean): Promise<string | undefined>;
  listen(callbacks: {
    opened: (date: string) => void;
    received: () => void;
    tokenChanged: (token: string) => void;
    resumed: () => void;
  }): () => void;
}
