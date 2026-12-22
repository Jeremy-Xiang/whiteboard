import { COLORS, type Identity } from '@whiteboard/protocol';

const ADJECTIVES = ['Quick', 'Calm', 'Bright', 'Bold', 'Quiet', 'Lucky', 'Swift', 'Sunny'];
const ANIMALS = ['Otter', 'Heron', 'Fox', 'Panda', 'Lynx', 'Robin', 'Seal', 'Badger'];

export function randomIdentity(random: () => number = Math.random): Identity {
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  return { name: `${pick(ADJECTIVES)} ${pick(ANIMALS)}`, color: pick(COLORS) };
}
