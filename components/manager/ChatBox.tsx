"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2, Send, Sparkles } from "lucide-react";
import { ChatResponse } from "@/lib/schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { postJson } from "./shared";

interface Msg {
  role: "user" | "assistant";
  text: string;
  source?: "gemini" | "mock";
  error?: boolean;
}

const SUGGESTIONS = ["Which coach has the most free seats?", "Any safety alerts?", "Which coach is most crowded?", "Where is the train now?"];

/** "Ask the feed" — Gemini answers with the latest train snapshot as context. */
export function ChatBox({ trainId }: { trainId: string }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [msgs, busy]);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    const history = msgs.filter((m) => !m.error).slice(-10).map(({ role, text }) => ({ role, text: text.slice(0, 2000) }));
    setMsgs((m) => [...m, { role: "user", text }]);
    setQ("");
    setBusy(true);
    try {
      const { data } = await postJson("/api/chat", { train_id: trainId, question: text.slice(0, 500), history }, ChatResponse);
      setMsgs((m) => [...m, { role: "assistant", text: data.answer, source: data.source }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: "assistant", text: `Couldn’t get an answer (${e instanceof Error ? e.message : "error"}).`, error: true }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div ref={listRef} className="scrollbar-thin max-h-56 min-h-[4.5rem] space-y-2 overflow-y-auto pr-1" aria-live="polite">
        {msgs.length === 0 && (
          <div className="flex flex-wrap gap-1.5">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => void ask(s)}
                className="rounded-full border border-zinc-200 px-2.5 py-1 text-xs text-zinc-600 hover:border-brand-500 hover:text-brand-700"
              >
                {s}
              </button>
            ))}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "max-w-[88%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm",
                m.role === "user" ? "bg-zinc-950 text-white" : m.error ? "bg-red-50 text-red-700" : "bg-muted text-foreground",
              )}
            >
              {m.text}
              {m.source && (
                <span className="mt-1 flex items-center gap-1 text-[10px] uppercase tracking-wide text-muted-foreground">
                  <Sparkles className="h-3 w-3" aria-hidden /> {m.source === "gemini" ? "Gemini" : "Mock answer"}
                </span>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Thinking…
          </div>
        )}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(q);
        }}
      >
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ask about this train’s coaches…"
          maxLength={500}
          aria-label="Ask a question about the camera feeds"
          className="h-9"
        />
        <Button type="submit" size="sm" disabled={busy || !q.trim()} aria-label="Send">
          <Send />
        </Button>
      </form>
    </div>
  );
}
