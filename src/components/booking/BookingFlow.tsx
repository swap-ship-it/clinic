"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  bookSlot,
  formatLongDate,
  formatTime,
  getAvailableSlots,
  nextDays,
  todayInIndia,
  type Slot,
} from "@/lib/booking";

type Step =
  | { name: "pick" }
  | { name: "details"; slot: Slot }
  | { name: "done"; slot: Slot; bookingId: string; patientName: string };

// Today's date only exists in the browser (avoids server/phone clock mismatch).
const noopSubscribe = () => () => {};
function useTodayIso(): string | null {
  return useSyncExternalStore(noopSubscribe, todayInIndia, () => null);
}

export default function BookingFlow() {
  const todayIso = useTodayIso();
  const days = useMemo(() => (todayIso ? nextDays(todayIso) : []), [todayIso]);

  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const selectedDay = pickedDay ?? days.find((d) => d.isOpen)?.iso ?? null;

  const [step, setStep] = useState<Step>({ name: "pick" });
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; slots: Slot[] | null; error: string | null } | null>(null);

  const loadKey = selectedDay ? `${selectedDay}#${reloadKey}` : null;
  const loading = loadKey !== null && loaded?.key !== loadKey;

  useEffect(() => {
    if (!selectedDay || !loadKey) return;
    let cancelled = false;
    getAvailableSlots(selectedDay)
      .then((slots) => !cancelled && setLoaded({ key: loadKey, slots, error: null }))
      .catch((e: Error) => !cancelled && setLoaded({ key: loadKey, slots: null, error: e.message }));
    return () => {
      cancelled = true;
    };
  }, [selectedDay, loadKey]);

  function chooseDay(iso: string) {
    setPickedDay(iso);
    setNotice(null);
  }

  function startOver() {
    setStep({ name: "pick" });
    setNotice(null);
    setReloadKey((k) => k + 1);
  }

  if (!todayIso) return <p className="text-lg">Loading…</p>;

  if (step.name === "done") {
    return <Confirmation {...step} onAgain={startOver} />;
  }

  if (step.name === "details") {
    return (
      <DetailsForm
        slot={step.slot}
        onBack={() => setStep({ name: "pick" })}
        onBooked={(bookingId, patientName) =>
          setStep({ name: "done", slot: step.slot, bookingId, patientName })
        }
        onTaken={(message) => {
          setNotice(message);
          setStep({ name: "pick" });
          setReloadKey((k) => k + 1);
        }}
      />
    );
  }

  const selected = days.find((d) => d.iso === selectedDay);

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="date-heading">
        <h2 id="date-heading" className="mb-3 text-xl font-semibold">
          1. Choose a date
        </h2>
        <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-2">
          {days.map((d) => {
            const active = d.iso === selectedDay;
            return (
              <button
                key={d.iso}
                type="button"
                disabled={!d.isOpen}
                onClick={() => chooseDay(d.iso)}
                aria-pressed={active}
                className={`flex min-h-16 min-w-20 shrink-0 flex-col items-center justify-center rounded-xl border-2 px-3 py-2 text-base font-semibold ${
                  active
                    ? "border-blue-700 bg-blue-700 text-white"
                    : d.isOpen
                      ? "border-zinc-300 bg-white text-zinc-900 active:bg-zinc-100"
                      : "border-zinc-200 bg-zinc-100 text-zinc-500"
                }`}
              >
                <span>{d.weekdayLabel}</span>
                <span className="text-sm font-normal">{d.isOpen ? d.dateLabel : "Closed"}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="time-heading">
        <h2 id="time-heading" className="mb-3 text-xl font-semibold">
          2. Choose a time{selected ? ` · ${selected.weekdayLabel} ${selected.dateLabel}` : ""}
        </h2>

        {notice && (
          <p role="alert" className="mb-3 rounded-lg border-2 border-red-700 bg-red-50 p-3 text-lg text-red-800">
            {notice}
          </p>
        )}

        {!selectedDay ? (
          <p className="text-lg text-zinc-700">The clinic is closed on these days.</p>
        ) : loading ? (
          <p className="text-lg text-zinc-700">Loading times…</p>
        ) : loaded?.error ? (
          <div className="flex flex-col gap-3">
            <p className="text-lg text-red-800">{loaded.error}</p>
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="min-h-12 rounded-xl border-2 border-zinc-400 px-4 text-lg font-semibold"
            >
              Try again
            </button>
          </div>
        ) : loaded?.slots && loaded.slots.length > 0 ? (
          <div className="grid grid-cols-3 gap-3">
            {loaded.slots.map((s) => (
              <button
                key={s.slot_id}
                type="button"
                onClick={() => {
                  setNotice(null);
                  setStep({ name: "details", slot: s });
                }}
                className="min-h-14 rounded-xl border-2 border-blue-700 bg-white text-lg font-semibold text-blue-800 active:bg-blue-50"
              >
                {formatTime(s.starts_at)}
              </button>
            ))}
          </div>
        ) : (
          <p className="text-lg text-zinc-700">No free times on this day. Please pick another date.</p>
        )}
      </section>
    </div>
  );
}

function DetailsForm({
  slot,
  onBack,
  onBooked,
  onTaken,
}: {
  slot: Slot;
  onBack: () => void;
  onBooked: (bookingId: string, patientName: string) => void;
  onTaken: (message: string) => void;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    const result = await bookSlot(slot.slot_id, name, phone);
    setSending(false);
    if (result.ok) onBooked(result.bookingId, name.trim());
    else if (result.reason === "taken") onTaken(result.message);
    else setError(result.message);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="rounded-xl bg-blue-50 p-4">
        <p className="text-base text-zinc-700">Your appointment</p>
        <p className="text-2xl font-bold text-zinc-900">{formatTime(slot.starts_at)}</p>
        <p className="text-lg text-zinc-800">{formatLongDate(slot.starts_at)}</p>
      </div>

      <label className="flex flex-col gap-2 text-lg font-semibold">
        Your name
        <input
          required
          minLength={2}
          maxLength={80}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-h-14 rounded-xl border-2 border-zinc-400 px-4 text-lg font-normal focus:border-blue-700 focus:outline-none"
        />
      </label>

      <label className="flex flex-col gap-2 text-lg font-semibold">
        Phone number
        <input
          required
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="e.g. 98765 43210"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className="min-h-14 rounded-xl border-2 border-zinc-400 px-4 text-lg font-normal focus:border-blue-700 focus:outline-none"
        />
      </label>

      {error && (
        <p role="alert" className="rounded-lg border-2 border-red-700 bg-red-50 p-3 text-lg text-red-800">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={sending}
        className="min-h-14 rounded-xl bg-blue-700 text-xl font-bold text-white active:bg-blue-800 disabled:bg-zinc-400"
      >
        {sending ? "Booking…" : "Confirm booking"}
      </button>
      <button
        type="button"
        onClick={onBack}
        disabled={sending}
        className="min-h-12 rounded-xl border-2 border-zinc-400 text-lg font-semibold text-zinc-800"
      >
        Back to times
      </button>
    </form>
  );
}

function Confirmation({
  slot,
  bookingId,
  patientName,
  onAgain,
}: {
  slot: Slot;
  bookingId: string;
  patientName: string;
  onAgain: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-4 text-center" role="status">
      <div className="flex h-20 w-20 items-center justify-center rounded-full bg-green-700 text-5xl text-white" aria-hidden>
        ✓
      </div>
      <h2 className="text-3xl font-bold text-green-800">You&apos;re booked!</h2>
      <p className="text-lg text-zinc-800">{patientName}</p>
      <div className="w-full rounded-xl bg-zinc-100 p-4">
        <p className="text-2xl font-bold text-zinc-900">{formatTime(slot.starts_at)}</p>
        <p className="text-lg text-zinc-800">{formatLongDate(slot.starts_at)}</p>
      </div>
      <p className="text-lg text-zinc-800">
        Booking reference:{" "}
        <span className="font-mono text-xl font-bold tracking-wider">{bookingId.slice(0, 8).toUpperCase()}</span>
      </p>
      <p className="text-base text-zinc-700">Please show this screen at the clinic desk.</p>
      <button
        type="button"
        onClick={onAgain}
        className="mt-2 min-h-14 w-full rounded-xl border-2 border-blue-700 text-xl font-semibold text-blue-800"
      >
        Book another appointment
      </button>
    </div>
  );
}
