export interface PublicVersionSnapshot {
  version: string;
  updatedAt: string;
}

let inProcessVersionCounter = 0;

export function bumpInProcessVersion(): void {
  inProcessVersionCounter += 1;
}

export function getInProcessVersionCounter(): number {
  return inProcessVersionCounter;
}
