import { createFileRoute } from "@tanstack/react-router";
import { OpenBoard } from "@/components/open-board";

export const Route = createFileRoute("/")({ component: OpenBoard });
