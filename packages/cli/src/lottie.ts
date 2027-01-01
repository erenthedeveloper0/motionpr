/**
 * `@erenthedeveloper0/motionpr/lottie`: browser-side observer for Lottie animations played by
 * `lottie-web`. Safe to ship in production bundles: without a capturing MotionPR agent in the page
 * `register()` and `attach()` return an inactive handle and add no listener. Does not import or
 * bundle lottie-web, and never plays, pauses or changes an animation outside a capture's replay.
 *
 * @example
 * import lottie from "lottie-web";
 * import { motionprLottie } from "@erenthedeveloper0/motionpr/lottie";
 *
 * motionprLottie.register(lottie);
 */
export {
  motionprLottie,
  motionprLottie as default,
  SUPPORTED_LOTTIE_RANGE,
} from "@motionpr/lottie";
export type {
  LottieAnimationLike,
  LottieAttachOptions,
  LottieHandle,
  LottiePlayerLike,
} from "@motionpr/lottie";
