/**
 * The bundled agent guide and acceptable use policy.
 *
 * @module
 */

import { readDataText } from "./paths.ts";

/** Topics of the guide, in reading order. */
export const GUIDE_TOPICS = [
  "overview",
  "identify",
  "parameters",
  "apply",
  "troubleshooting",
  "integration",
] as const;

/** One of {@link GUIDE_TOPICS}. */
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

/** Whether a string names a guide topic. */
export function isGuideTopic(topic: string): topic is GuideTopic {
  return (GUIDE_TOPICS as readonly string[]).includes(topic);
}

/**
 * Return one topic of the guide as Markdown.
 *
 * @throws RangeError when the topic does not exist.
 */
export function readGuide(topic: string): string {
  if (!isGuideTopic(topic)) throw new RangeError(topic);
  return readDataText(`guide/${topic}.md`);
}

/** Return the acceptable use policy as Markdown. */
export function readPolicy(): string {
  return readDataText("policy/acceptable-use.md");
}
