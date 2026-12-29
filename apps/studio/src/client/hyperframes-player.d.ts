import type { DetailedHTMLProps, HTMLAttributes } from "react";
import type { HyperframesPlayer } from "@hyperframes/player";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "hyperframes-player": DetailedHTMLProps<
        HTMLAttributes<HyperframesPlayer> & {
          src?: string;
          controls?: boolean | string;
          fit?: string;
        },
        HyperframesPlayer
      >;
    }
  }
}
