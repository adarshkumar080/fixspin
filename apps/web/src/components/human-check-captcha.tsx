"use client";

import * as React from "react";
import { Button, Input, Label } from "@/components/ui/primitives";

export interface HumanCaptchaState {
  challengeToken: string;
  answer: string;
}

export function HumanCheckCaptcha({
  resetKey,
  onChange
}: {
  resetKey: number;
  onChange: (state: HumanCaptchaState) => void;
}) {
  const [question, setQuestion] = React.useState("Loading...");
  const [challengeToken, setChallengeToken] = React.useState("");
  const [answer, setAnswer] = React.useState("");

  const loadChallenge = React.useCallback(async () => {
    setAnswer("");
    onChange({ challengeToken: "", answer: "" });
    try {
      const res = await fetch("/api/captcha", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { question: string; challengeToken: string };
      setQuestion(data.question);
      setChallengeToken(data.challengeToken);
      onChange({ challengeToken: data.challengeToken, answer: "" });
    } catch {
      setQuestion("Retry");
    }
  }, [onChange]);

  React.useEffect(() => {
    void loadChallenge();
  }, [loadChallenge, resetKey]);

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="human-check-answer" className="text-xs font-semibold uppercase tracking-wide text-slate-700">
          Human check: {question}
        </Label>
        <Button
          type="button"
          variant="ghost"
          className="px-2 py-1 text-xs"
          onClick={() => void loadChallenge()}
        >
          New question
        </Button>
      </div>
      <Input
        id="human-check-answer"
        type="text"
        inputMode="numeric"
        required
        placeholder="Enter answer (e.g. 12)"
        value={answer}
        onChange={(e) => {
          const val = e.target.value;
          setAnswer(val);
          onChange({ challengeToken, answer: val });
        }}
      />
    </div>
  );
}

export async function verifyHumanCaptcha(state: HumanCaptchaState): Promise<{
  ok: boolean;
  message?: string;
}> {
  if (!state.challengeToken || !state.answer.trim()) {
    return { ok: false, message: "Please answer the quick human check." };
  }
  const res = await fetch("/api/captcha", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state)
  });
  if (res.ok) {
    return { ok: true };
  }
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  return {
    ok: false,
    message: body.error?.message ?? "Incorrect verification answer. Please try again."
  };
}
