import type { ReactNode } from "react";
import c from "config";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@/components/shadcn/ui/card";
import {
	getMlhLink,
	MLH_RECONNECT,
	mlhEnabled,
	syncUser,
} from "@/lib/mlh/service";
import { ConnectMlhCard } from "./ConnectMlh";
import RegisterAgainButton from "./RegisterAgainButton";

/** Syncs on load, then shows only what the hacker has to act on. */
export default async function MlhStatus({ clerkID }: { clerkID: string }) {
	if (!mlhEnabled()) return null;
	const result = await syncUser(clerkID);
	const link = await getMlhLink(clerkID);

	// Without a link, "pending" means we couldn't check, so don't ask yet.
	if (link ? link.lastError === MLH_RECONNECT : result === "not-connected")
		return (
			<Wrapper>
				<ConnectMlhCard redirectPath="/dash" registered />
			</Wrapper>
		);

	if (link?.participationStatus === "canceled")
		return (
			<Notice title="Your MLH registration is canceled">
				<p>
					You canceled on MLH, so we&apos;ve cleared your RSVP. Still
					coming to {c.hackathonName}? Register again, then RSVP.
				</p>
				<RegisterAgainButton />
			</Notice>
		);

	if (link?.participationStatus === "rejected")
		return (
			<Notice title="Your MLH registration wasn't accepted">
				<p>
					The organizers turned down your registration on MLH. If you
					think that&apos;s a mistake, email{" "}
					<a className="underline" href={`mailto:${c.issueEmail}`}>
						{c.issueEmail}
					</a>
					.
				</p>
			</Notice>
		);

	return null;
}

function Wrapper({ children }: { children: ReactNode }) {
	return <div className="px-2 pt-10">{children}</div>;
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
	return (
		<Wrapper>
			<Card>
				<CardHeader>
					<CardTitle>{title}</CardTitle>
				</CardHeader>
				<CardContent className="space-y-4 text-sm">
					{children}
				</CardContent>
			</Card>
		</Wrapper>
	);
}
