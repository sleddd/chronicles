/*
 * The chat orb's looks, the same twelve as the Chronicles AI app's companion (OrbAvatar in the
 * Smith app): six characters, each Round (a sphere) or Shaped (sculpted). The standard look,
 * Familiar · Round, is the drawn teal-to-violet orb; the others are pictures. Sam's default is
 * Familiar · Shaped (DEFAULT_LOOK)
 * (`assets/orbs/orb_<id>.webp`) with a face drawn over them. Pure: no React.
 */

export type OrbCharacter = 'familiar' | 'expressive' | 'refined' | 'analytical' | 'wry' | 'imaginative';
export type OrbForm = 'sphere' | 'sculpted';
export type OrbFaceStyle = 'dotsWithCheeks' | 'ovalsWithCheeks' | 'bigEyesWithBrows' | 'contentArcs' | 'glowingDashes' | 'halfLidded';

export const ORB_CHARACTERS: OrbCharacter[] = ['familiar', 'expressive', 'refined', 'analytical', 'wry', 'imaginative'];
export const ORB_FORMS: { form: OrbForm; title: string }[] = [{ form: 'sphere', title: 'Round' }, { form: 'sculpted', title: 'Shaped' }];

export interface OrbLook {
  id: string;
  character: OrbCharacter;
  form: OrbForm;
  /** "Familiar" */
  title: string;
  face: OrbFaceStyle;
  /** The eyes' colour (and the brows', the mouth's) */
  feature: string;
  /** The picture's size against the body (1 = the body's width), null for the drawn orb */
  frame: { w: number; h: number } | null;
  /** Where the face sits on the picture, as a share of the body */
  faceOffset: { x: number; y: number };
  /** Its light on the floor, left to right */
  floor: [string, string];
  floorOpacity: number;
  /** A CSS filter for the picture ('' for none) */
  tone: string;
}

export const STANDARD_ORB = 'familiar_sphere';

/** The pictures' pixel sizes; a picture drawn 212px across a body is the body's size */
const ART: Record<string, [number, number]> = {
  familiar_sphere: [231, 207], familiar_sculpted: [224, 196],
  expressive_sphere: [234, 220], expressive_sculpted: [204, 253],
  refined_sphere: [213, 204], refined_sculpted: [195, 282],
  analytical_sphere: [228, 215], analytical_sculpted: [213, 209],
  wry_sphere: [232, 220], wry_sculpted: [237, 210],
  imaginative_sphere: [233, 215], imaginative_sculpted: [248, 235],
};
const DESIGN_PX = 212;

const FACE_OFFSET: Record<string, [number, number]> = {
  refined_sculpted: [-0.02, 0.2], familiar_sculpted: [0, 0.05], wry_sphere: [0, 0.06], wry_sculpted: [0.03, 0.08],
};

function faceOf(character: OrbCharacter, form: OrbForm): OrbFaceStyle {
  switch (character) {
    case 'familiar': return form === 'sphere' ? 'dotsWithCheeks' : 'ovalsWithCheeks';
    case 'expressive': return 'bigEyesWithBrows';
    case 'refined': case 'imaginative': return 'contentArcs';
    case 'analytical': return 'glowingDashes';
    case 'wry': return 'halfLidded';
  }
}

const INK_88 = 'rgba(8, 8, 15, 0.88)';
const FEATURE: Record<OrbCharacter, string> = {
  familiar: INK_88, expressive: INK_88, refined: INK_88, analytical: '#7fe8ff', wry: '#fff1e0', imaginative: '#e6deff',
};

function floorOf(character: OrbCharacter, form: OrbForm): { floor: [string, string]; floorOpacity: number } {
  switch (character) {
    case 'familiar': return { floor: ['#3d83f6', '#5763fb'], floorOpacity: 1 };
    case 'expressive': return { floor: ['#6fa8ff', '#e87fe0'], floorOpacity: 1 };
    case 'refined': return form === 'sculpted'
      ? { floor: ['#ffe2b8', '#ffc890'], floorOpacity: 0.8 }
      : { floor: ['#dce8ff', '#ffe6d2'], floorOpacity: 0.7 };
    case 'analytical': return { floor: ['#2fa8ff', '#3fd8ff'], floorOpacity: 1 };
    case 'wry': return { floor: ['#7a50ff', '#c86cff'], floorOpacity: 1 };
    case 'imaginative': return { floor: ['#6fa8ff', '#c86cff'], floorOpacity: 1 };
  }
}

function lookOf(character: OrbCharacter, form: OrbForm): OrbLook {
  const id = `${character}_${form}`;
  const [pw, ph] = ART[id];
  const scale = id === 'refined_sculpted' ? 0.86 : 1;
  const [fx, fy] = FACE_OFFSET[id] ?? [0, 0];
  return {
    id, character, form,
    title: character[0].toUpperCase() + character.slice(1),
    face: faceOf(character, form),
    feature: FEATURE[character],
    frame: id === STANDARD_ORB ? null : { w: (pw / DESIGN_PX) * scale, h: (ph / DESIGN_PX) * scale },
    faceOffset: { x: fx, y: fy },
    ...floorOf(character, form),
    // Wry's picture is toned down (SwiftUI saturation 0.62, brightness −0.04)
    tone: character === 'wry' ? 'saturate(0.62) brightness(0.96)' : '',
  };
}

/** Every look, Round first, then Shaped, each in the characters' order */
export const ORB_LOOKS: OrbLook[] = ORB_FORMS.flatMap(({ form }) => ORB_CHARACTERS.map(c => lookOf(c, form)));

/** The look Sam has until the person picks one: Familiar · Shaped (the owner's choice, 19 December 2026) */
export const DEFAULT_LOOK = 'familiar_sculpted';

/** A saved id as its look; anything unknown (or nothing) is the default one */
export function orbLook(id: string | null | undefined): OrbLook {
  return ORB_LOOKS.find(l => l.id === id) ?? ORB_LOOKS.find(l => l.id === DEFAULT_LOOK)!;
}

/** Whether a look has blush on its cheeks */
export const hasCheeks = (face: OrbFaceStyle) => face === 'dotsWithCheeks' || face === 'ovalsWithCheeks';

const ART_URLS = import.meta.glob('../assets/orbs/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

/** A look's picture, or null for the drawn orb */
export function orbArtUrl(look: OrbLook): string | null {
  if (!look.frame) return null;
  return ART_URLS[`../assets/orbs/orb_${look.id}.webp`] ?? null;
}
