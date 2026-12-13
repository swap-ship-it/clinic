import BookingFlow from "@/components/booking/BookingFlow";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 py-6">
      <h1 className="mb-6 text-3xl font-bold text-zinc-900">Book an appointment</h1>
      <BookingFlow />
    </main>
  );
}
