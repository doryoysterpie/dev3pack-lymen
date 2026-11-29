// Pure view props and state transitions for CheckinPanel (E-05, app half). Kept free of React and
// React Native imports so Node tests verify directly that the registration ID input is masked with
// secureTextEntry, no displayed text ever holds the registration ID, and the field is cleared once
// the check-in POST returns.

import type { CheckinResult } from "./client.ts";
import { DEVELOPMENT_BUILD_REQUIRED_MESSAGE } from "./dev-build.ts";
import {
  prepareCheckin,
  type CheckinFlowDeps,
  type PreparedCheckin,
} from "./flow.ts";

export type ReadyCheckin = Extract<PreparedCheckin, { ok: true }>;

export type CheckinScreenCaptureState = "blocking" | "blocked" | "unavailable";

export interface CheckinPanelState {
  readonly registrationText: string;
  readonly busy: boolean;
  readonly ready: ReadyCheckin | null;
  readonly result: CheckinResult | null;
}

export const INITIAL_CHECKIN_PANEL_STATE: CheckinPanelState = {
  registrationText: "",
  busy: false,
  ready: null,
  result: null,
};

export interface CheckinRegistrationInputProps {
  readonly value: string;
  readonly secureTextEntry: true;
  readonly autoCapitalize: "characters";
  readonly autoCorrect: false;
  readonly placeholder: string;
}

export type CheckinPanelStepView =
  | {
      readonly kind: "blocking";
      readonly message: string;
    }
  | {
      readonly kind: "unavailable";
      readonly message: string;
    }
  | {
      readonly kind: "form";
      readonly label: string;
      readonly input: CheckinRegistrationInputProps;
      readonly submitTitle: string;
      readonly submitDisabled: boolean;
    }
  | {
      readonly kind: "confirm";
      readonly label: string;
      readonly lines: readonly string[];
      readonly signTitle: string;
      readonly signDisabled: boolean;
      readonly cancelTitle: string;
      readonly cancelDisabled: boolean;
    };

export interface CheckinPanelView {
  readonly step: CheckinPanelStepView;
  readonly resultText: string | null;
}

/** Pure projection from panel state and screen-capture status to rendered props and displayed text. */
export function checkinPanelView(
  state: CheckinPanelState,
  screenCapture: CheckinScreenCaptureState = "blocked",
): CheckinPanelView {
  if (screenCapture === "blocking") {
    return {
      step: {
        kind: "blocking",
        message: "Blocking screen capture for check-in...",
      },
      resultText: null,
    };
  }
  if (screenCapture === "unavailable") {
    return {
      step: {
        kind: "unavailable",
        message: DEVELOPMENT_BUILD_REQUIRED_MESSAGE,
      },
      resultText: null,
    };
  }
  const step: CheckinPanelStepView =
    state.ready === null
      ? {
          kind: "form",
          label: "Registration ID (first check-in only)",
          input: {
            value: state.registrationText,
            secureTextEntry: true,
            autoCapitalize: "characters",
            autoCorrect: false,
            placeholder: "LMN-0001",
          },
          submitTitle: state.busy ? "Connecting" : "Check in",
          submitDisabled: state.busy,
        }
      : {
          kind: "confirm",
          label: "Your wallet will be asked to sign exactly this message:",
          lines: state.ready.preview.lines,
          signTitle: state.busy ? "Signing" : "Sign this message",
          signDisabled: state.busy,
          cancelTitle: "Cancel",
          cancelDisabled: state.busy,
        };

  const resultText =
    state.result === null
      ? null
      : state.result.ok
        ? `Checked in at station ${state.result.station}, session ${state.result.session}. Your pass is ${state.result.mint}.`
        : state.result.message;

  return { step, resultText };
}

/** State after `shown.sign()` finishes; clears `registrationText` whenever the POST returned. */
export function afterCheckinSign(
  state: CheckinPanelState,
  result: CheckinResult,
  postReturned: boolean,
): CheckinPanelState {
  return {
    registrationText: postReturned ? "" : state.registrationText,
    busy: false,
    ready: null,
    result,
  };
}

/**
 * Prepares a check-in while wrapping `deps.fetchFn` so `onPostReturn` runs once the check-in POST
 * settles (whether with an HTTP response or a transport error).
 */
export function preparePanelCheckin(
  deps: CheckinFlowDeps,
  input: { readonly qr: string; readonly registrationText: string },
  onPostReturn: () => void,
): Promise<PreparedCheckin> {
  return prepareCheckin(
    {
      ...deps,
      fetchFn: async (url, init) => {
        try {
          return await deps.fetchFn(url, init);
        } finally {
          onPostReturn();
        }
      },
    },
    input,
  );
}
