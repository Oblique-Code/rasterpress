/**
 * Public surface of the client-side presentation reader.
 *
 * Everything here runs in the browser: .pptx is unzipped and parsed from
 * OOXML, legacy .ppt is decoded straight out of its OLE2 record stream.
 */
export type { PptDeck, PptSlide, Shape } from "./types";
export type { ImageMap } from "./draw";
export { deckToImages, renderDeckImage, zipDeckImages, type DeckImageFile, type DeckImageOptions } from "./deckimages";
export { deckToText, textExtension, defaultTextOptions, type TextOptions } from "./decktext";
export {
  PAGE_SIZES,
  containerOf,
  deckToPdf,
  friendlyPptError,
  loadPresentation,
  prepareImages,
  renderSlideImage,
  renderSlideThumb,
  type PdfOptions,
  type PdfResult,
  type PptFormat,
  type SlideImage,
} from "./export";

/** extensions the slide tool accepts */
export const PPT_EXTENSIONS = [".pptx", ".ppt"] as const;

export function looksLikePresentation(file: { name: string; type?: string }): boolean {
  const type = file.type ?? "";
  if (/presentation|powerpoint/i.test(type)) return true;
  return /\.(pptx|ppt)$/i.test(file.name);
}
