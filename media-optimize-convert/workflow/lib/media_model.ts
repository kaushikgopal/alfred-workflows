/** Tool-neutral facts shared by media probing and planning. */

export type MediaKind = "image" | "video" | "pdf";

export interface MediaInfo {
  readonly path: string;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly ext: string;
  readonly formatName: string;
  readonly mediaKind: MediaKind;
  readonly width: number | null;
  readonly height: number | null;
  readonly pageCount?: number | null;
  readonly durationSec: number | null;
  readonly hasAudio: boolean;
  readonly hasAlpha: boolean;
  readonly isAnimated: boolean;
  readonly iccProfile: string | null;
  readonly error: string | null;
}
