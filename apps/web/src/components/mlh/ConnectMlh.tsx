"use client";
import { useState, type ReactNode } from "react";
import { useReverification, useUser } from "@clerk/nextjs";
import { toast } from "sonner";
import c from "config";
import { Button } from "@/components/shadcn/ui/button";
import {
	Card,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/shadcn/ui/card";

export function ConnectMlhButton({
	redirectPath,
	additionalScopes = [],
	children,
}: {
	redirectPath: string;
	additionalScopes?: string[];
	children: ReactNode;
}) {
	const { user } = useUser();
	const [isLoading, setIsLoading] = useState(false);

	const connect = useReverification(async () => {
		const redirectUrl = window.location.origin + redirectPath;
		const account = user?.externalAccounts.find(
			(a) => a.provider === "custom_mymlh",
		);
		// Already connected: get a fresh token, or one with more scopes.
		if (account?.verification?.status === "verified")
			return account.reauthorize({ additionalScopes, redirectUrl });
		// Left behind when someone starts connecting and doesn't finish.
		await account?.destroy();
		return user?.createExternalAccount({
			strategy: "oauth_custom_mymlh",
			additionalScopes,
			redirectUrl,
		});
	});

	async function onClick() {
		setIsLoading(true);
		try {
			const account = await connect();
			const url = account?.verification?.externalVerificationRedirectURL;
			if (!url) throw new Error("Clerk returned no MLH sign-in link");
			window.location.href = url.href;
		} catch (error) {
			console.error(error);
			toast.error("Couldn't open MLH. Please try again.");
			setIsLoading(false);
		}
	}

	return (
		<Button type="button" disabled={!user || isLoading} onClick={onClick}>
			{isLoading ? "Opening MLH..." : children}
		</Button>
	);
}

export function ConnectMlhCard({
	redirectPath,
	registered = false,
}: {
	redirectPath: string;
	/** Already registered with HackKit, but not on MLH. */
	registered?: boolean;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Connect your MLH account</CardTitle>
			</CardHeader>
			<CardContent className="space-y-3 text-sm">
				<p className="font-medium">
					{registered
						? "Connect MLH to finish registering with MLH."
						: `You need an MLH account to register for ${c.hackathonName}.`}
				</p>
				<ul className="list-disc space-y-2 pl-5">
					<li>
						<span className="font-bold">What we read:</span> your
						name, contact details, age, demographics, education,
						dietary needs, shirt size and social accounts. We use
						them to fill in your registration.
					</li>
					<li>
						<span className="font-bold">What we update:</span> if
						you change your name, pronouns, country, gender, race or
						shirt size here, we save it to your MLH profile too.
						Changes you make on MLH also show up here.
					</li>
					<li>
						<span className="font-bold">
							Before you can connect:
						</span>{" "}
						MLH will ask for your birthday, demographics and
						education if they&apos;re missing from your profile.
					</li>
				</ul>
			</CardContent>
			<CardFooter>
				<ConnectMlhButton redirectPath={redirectPath}>
					Connect MLH
				</ConnectMlhButton>
			</CardFooter>
		</Card>
	);
}
