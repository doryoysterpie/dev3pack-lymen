// The check-in panel shown under a scanned station QR (E-05, app half). It runs the flow in
// flow.ts with the real wallet signer, the device's Ed25519 and the configured API, in two steps:
// "Check in" connects the wallet and shows the exact five-line message (which holds no
// registration ID; the ID travels only in the POST body), and only the separate "Sign this
// message" button, shown with that message, has the wallet sign it. Input props and state
// transitions come from panel.ts so the registration ID input is always masked with
// secureTextEntry, never shown in clear text, and cleared once the check-in POST returns. While
// mounted, CheckinPanel blocks screenshots and the Recents snapshot through expo-screen-capture,
// loaded lazily on mount.

import { useEffect, useState } from "react";
import { Button, StyleSheet, Text, TextInput, View } from "react-native";

import { CHECKIN_API_URL, STATION_SIGNERS } from "./config.ts";
import { ed25519Verify } from "./ed25519.ts";
import type { CheckinFlowDeps } from "./flow.ts";
import { appFetch } from "./http.ts";
import { walletSigner } from "./mwa.ts";
import {
  afterCheckinSign,
  checkinPanelView,
  INITIAL_CHECKIN_PANEL_STATE,
  preparePanelCheckin,
  type CheckinPanelState,
  type CheckinScreenCaptureState,
  type ReadyCheckin,
} from "./panel.ts";
import { acquireScreenCaptureBlock } from "./screen-capture.ts";

const deps: CheckinFlowDeps = {
  apiBase: CHECKIN_API_URL,
  allowlist: STATION_SIGNERS,
  nowMs: () => Date.now(),
  verify: ed25519Verify,
  signer: walletSigner,
  fetchFn: appFetch,
};

export function CheckinPanel({ qr }: { readonly qr: string }) {
  const [state, setState] = useState<CheckinPanelState>(
    INITIAL_CHECKIN_PANEL_STATE,
  );
  const [screenCapture, setScreenCapture] =
    useState<CheckinScreenCaptureState>("blocking");

  useEffect(() => {
    let active = true;
    let release: (() => Promise<void>) | null = null;
    void acquireScreenCaptureBlock().then(
      (fn) => {
        if (!active) {
          void fn().catch(() => {});
          return;
        }
        release = fn;
        setScreenCapture("blocked");
      },
      () => {
        if (active) setScreenCapture("unavailable");
      },
    );
    return () => {
      active = false;
      if (release !== null) {
        const fn = release;
        release = null;
        void fn().catch(() => {});
      }
    };
  }, []);

  const checkIn = async () => {
    const registrationText = state.registrationText;
    setState((prev) => ({
      ...prev,
      busy: true,
      ready: null,
      result: null,
    }));
    try {
      const prepared = await preparePanelCheckin(
        deps,
        { qr, registrationText },
        () => {
          setState((prev) => ({ ...prev, registrationText: "" }));
        },
      );
      setState((prev) =>
        prepared.ok
          ? { ...prev, busy: false, ready: prepared }
          : { ...prev, busy: false, result: prepared },
      );
    } catch {
      setState((prev) => ({ ...prev, busy: false }));
    }
  };

  const signShown = async (shown: ReadyCheckin) => {
    let postReturned = false;
    setState((prev) => ({ ...prev, busy: true }));
    try {
      const outcome = await shown.sign();
      // preparePanelCheckin clears registrationText in its fetchFn finally once the POST returns;
      // pass true when registrationText was already cleared (or for any non-pre-POST outcome).
      postReturned =
        outcome.ok ||
        (outcome.error !== "wallet_declined" &&
          outcome.error !== "development_build_required" &&
          outcome.error !== "station_qr_expired" &&
          outcome.error !== "station_qr_invalid" &&
          outcome.error !== "station_qr_unchecked");
      setState((prev) => afterCheckinSign(prev, outcome, postReturned));
    } catch {
      setState((prev) => ({ ...prev, busy: false }));
    }
  };

  const view = checkinPanelView(state, screenCapture);

  return (
    <View style={styles.panel}>
      {view.step.kind === "blocking" || view.step.kind === "unavailable" ? (
        <Text style={styles.body}>{view.step.message}</Text>
      ) : view.step.kind === "form" ? (
        <>
          <Text style={styles.label}>{view.step.label}</Text>
          <TextInput
            style={styles.input}
            value={view.step.input.value}
            secureTextEntry={view.step.input.secureTextEntry}
            onChangeText={(registrationText) =>
              setState((prev) => ({ ...prev, registrationText }))
            }
            autoCapitalize={view.step.input.autoCapitalize}
            autoCorrect={view.step.input.autoCorrect}
            placeholder={view.step.input.placeholder}
          />
          <Button
            title={view.step.submitTitle}
            disabled={view.step.submitDisabled}
            onPress={() => void checkIn()}
          />
        </>
      ) : (
        <>
          <Text style={styles.label}>{view.step.label}</Text>
          <View style={styles.message}>
            {view.step.lines.map((line, i) => (
              <Text key={i} style={styles.mono} selectable>
                {line}
              </Text>
            ))}
          </View>
          <Button
            title={view.step.signTitle}
            disabled={view.step.signDisabled}
            onPress={() => {
              if (state.ready !== null) void signShown(state.ready);
            }}
          />
          <Button
            title={view.step.cancelTitle}
            disabled={view.step.cancelDisabled}
            onPress={() => setState((prev) => ({ ...prev, ready: null }))}
          />
        </>
      )}
      {view.resultText === null ? null : (
        <Text style={styles.body}>{view.resultText}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 8, marginTop: 12 },
  label: { fontSize: 13, fontWeight: "600" },
  input: { borderWidth: 1, borderRadius: 6, padding: 8, fontSize: 16 },
  message: { borderWidth: 1, borderRadius: 6, padding: 8, gap: 2 },
  mono: { fontFamily: "monospace", fontSize: 13 },
  body: { fontSize: 16, lineHeight: 22 },
});
