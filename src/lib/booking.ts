// Booking helpers for the patient page.
// All rules (no double booking, no past/blocked slots) are enforced in the
// database functions; this file only calls them and formats results.
import { createClient } from "@/lib/supabase/client";

export const CLINIC_TZ = "Asia/Kolkata";
export const DAYS_AHEAD = 14;
const OPEN_WEEKDAYS = [1, 2, 3, 4, 5, 6]; // Mon-Sat (0 = Sunday). Display only; the DB schedule decides.

export type Slot = { slot_id: number; starts_at: string; ends_at: string };

export type BookResult =
  | { ok: true; bookingId: string }
  | { ok: false; reason: "taken" | "invalid" | "error"; message: string };

// Today's date in India as "YYYY-MM-DD".
export function todayInIndia(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: CLINIC_TZ }).format(new Date());
}

export type Day = { iso: string; weekdayLabel: string; dateLabel: string; isOpen: boolean };

export function nextDays(todayIso: string, count = DAYS_AHEAD): Day[] {
  // Noon UTC avoids any date shifting when adding days.
  const base = new Date(`${todayIso}T12:00:00Z`);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(base.getTime() + i * 86_400_000);
    return {
      iso: d.toISOString().slice(0, 10),
      weekdayLabel:
        i === 0 ? "Today" : i === 1 ? "Tomorrow" : d.toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" }),
      dateLabel: d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }),
      isOpen: OPEN_WEEKDAYS.includes(d.getUTCDay()),
    };
  });
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: CLINIC_TZ,
  });
}

export function formatLongDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: CLINIC_TZ,
  });
}

export async function getAvailableSlots(dayIso: string): Promise<Slot[]> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("available_slots", { p_day: dayIso });
  if (error) throw new Error("Could not load times. Please check your connection and try again.");
  return (data ?? []) as Slot[];
}

export async function bookSlot(slotId: number, name: string, phone: string): Promise<BookResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("book_slot", {
    p_slot_id: slotId,
    p_name: name,
    p_phone: phone,
  });
  if (!error) return { ok: true, bookingId: data as string };
  if (error.code === "PT409") return { ok: false, reason: "taken", message: error.message };
  if (error.code === "PT422" || error.code === "PT404")
    return { ok: false, reason: "invalid", message: error.message };
  return { ok: false, reason: "error", message: "Something went wrong. Please try again." };
}
