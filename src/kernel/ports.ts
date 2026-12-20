export interface Host {
  createBlock(request: { id: string; sessionId: string; command: string[] }): Promise<string>;
}

export interface Clock {
  now(): number;
}
