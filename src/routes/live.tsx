import { createFileRoute } from "@tanstack/react-router";
import { LiveBoard } from "@/components/live-board";

export const Route = createFileRoute("/live")({
  head: () => ({ meta: [{ title: "Open Board · live" }] }),
  component: LiveBoard,
});
