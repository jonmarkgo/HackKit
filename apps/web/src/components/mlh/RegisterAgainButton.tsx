"use client";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";
import { registerAgainOnMlh } from "@/actions/mlh";
import { Button } from "@/components/shadcn/ui/button";

export default function RegisterAgainButton() {
	const showError = () => {
		toast.error("Couldn't register you on MLH. Please try again.");
	};
	const { execute, isExecuting } = useAction(registerAgainOnMlh, {
		onSuccess: ({ data }) => {
			if (data?.success) toast.success("You're registered again!");
			else showError();
		},
		onError: showError,
	});

	return (
		<Button disabled={isExecuting} onClick={() => execute()}>
			{isExecuting ? "Registering..." : "Register again"}
		</Button>
	);
}
