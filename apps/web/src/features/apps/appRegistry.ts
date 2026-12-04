export type FmkalAppId = 'cloud';

export interface FmkalAppDefinition {
  readonly id: FmkalAppId;
  readonly labelKey: 'brand.cloud';
  readonly standaloneFullscreen: boolean;
}

/**
 * Application registry for the FMKAL Cloud platform.
 */
export const FMKAL_APPS: readonly FmkalAppDefinition[] = [
  {
    id: 'cloud',
    labelKey: 'brand.cloud',
    standaloneFullscreen: false,
  },
];
