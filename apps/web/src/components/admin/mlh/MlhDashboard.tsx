"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";
import {
	refreshMlh,
	useMyAccountForMlh as setMyAccountForMlh,
	type MlhAdminState,
} from "@/actions/admin/mlh-actions";
import { ConnectMlhButton } from "@/components/mlh/ConnectMlh";
import { Button } from "@/components/shadcn/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/shadcn/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/shadcn/ui/table";

const REFRESH_MS = 30_000;
const ORGANIZER_SCOPES = [
	"organizer:read:participation",
	"organizer:write:participation",
];
const COUNT_LABELS: [keyof MlhAdminState["counts"], string][] = [
	["connected", "Connected"],
	["notConnected", "Not connected"],
	["registered", "Registered on MLH"],
	["checkedIn", "Checked in on MLH"],
	["pending", "Waiting to sync"],
	["failed", "Failed"],
];
const STATUS_LABELS: Record<string, string> = {
	registered: "Registered",
	checked_in: "Checked in",
	canceled: "Canceled",
	rejected: "Rejected",
};

export default function MlhDashboard() {
	const [state, setState] = useState<MlhAdminState | null>(null);
	const [refreshFailed, setRefreshFailed] = useState(false);
	const [connectMessage, setConnectMessage] = useState<string | null>(null);

	async function refresh() {
		const result = await refreshMlh().catch(() => undefined);
		if (result?.data) setState(result.data);
		setRefreshFailed(!result?.data);
	}

	useEffect(() => {
		let running = false;
		async function tick() {
			if (running) return;
			running = true;
			await refresh();
			running = false;
		}
		tick();
		const timer = setInterval(tick, REFRESH_MS);
		return () => clearInterval(timer);
	}, []);

	const { execute: chooseMe, isExecuting } = useAction(setMyAccountForMlh, {
		onSuccess: async ({ data }) => {
			if (data?.success) {
				setConnectMessage(null);
				toast.success("Syncing with your MLH account.");
				await refresh();
			} else if (data?.needsConnect) {
				setConnectMessage(data.message ?? "Connect MLH to continue.");
			} else {
				toast.error(data?.message ?? "Couldn't reach MLH.");
			}
		},
		onError: () => {
			toast.error("Couldn't change the syncing organizer.");
		},
	});

	if (!state)
		return (
			<p>
				{refreshFailed
					? "Couldn't load MLH sync. Trying again soon."
					: "Loading..."}
			</p>
		);

	return (
		<div className="space-y-6">
			{refreshFailed && (
				<p role="status" className="text-sm text-red-500">
					Couldn&apos;t refresh. These numbers may be out of date.
				</p>
			)}
			<Card>
				<CardHeader>
					<CardTitle>Syncing organizer</CardTitle>
					<CardDescription>
						{state.organizer
							? `Check-ins are sent to MLH as ${state.organizer.name}${state.organizer.isMe ? " (you)" : ""}.`
							: "No one is set up yet, so check-ins aren't reaching MLH."}
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-3 text-sm">
					{state.organizerError && (
						<p className="text-red-500">{state.organizerError}</p>
					)}
					{connectMessage && (
						<div>
							<p className="text-red-500">{connectMessage}</p>
							<p>
								Connect an MLH account that organizes this
								event, then choose &quot;Use my MLH
								account&quot; again.
							</p>
						</div>
					)}
					<div className="flex flex-wrap gap-2">
						<Button
							disabled={isExecuting}
							onClick={() => chooseMe()}
						>
							{isExecuting ? "Checking..." : "Use my MLH account"}
						</Button>
						{connectMessage && (
							<ConnectMlhButton
								redirectPath="/admin/mlh"
								additionalScopes={ORGANIZER_SCOPES}
							>
								Connect MLH
							</ConnectMlhButton>
						)}
					</div>
				</CardContent>
			</Card>

			<dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
				{COUNT_LABELS.map(([key, label]) => (
					<Card key={key} className="p-4">
						<dt className="text-sm text-muted-foreground">
							{label}
						</dt>
						<dd className="text-3xl font-bold">
							{state.counts[key]}
						</dd>
					</Card>
				))}
			</dl>

			<List
				title="Failed syncs"
				description="These are retried automatically, unless the person has to reconnect MLH."
				columns={["Name", "Problem"]}
				rows={state.failures.map((person) => [
					<UserLink key="user" {...person} />,
					person.error,
				])}
			/>
			<List
				title="Checked in here, but not on MLH"
				description="They canceled or were rejected on MLH. Fix their status on MLH."
				columns={["Name", "MLH status"]}
				rows={state.mismatches.map((person) => [
					<UserLink key="user" {...person} />,
					STATUS_LABELS[person.status] ?? person.status,
				])}
			/>
			<List
				title="Registered on MLH only"
				description="They still need to register here."
				columns={["Name", "Email", "MLH status"]}
				rows={state.onlyOnMlh.map((person) => [
					person.name,
					person.email,
					STATUS_LABELS[person.status] ?? person.status,
				])}
			/>
		</div>
	);
}

function UserLink({ name, hackerTag }: { name: string; hackerTag: string }) {
	return (
		<Link className="underline" href={`/@${hackerTag}`}>
			{name}
		</Link>
	);
}

function List({
	title,
	description,
	columns,
	rows,
}: {
	title: string;
	description: string;
	columns: string[];
	rows: ReactNode[][];
}) {
	return (
		<section>
			<h2 className="text-lg font-bold">
				{title} ({rows.length})
			</h2>
			<p className="text-sm text-muted-foreground">{description}</p>
			{rows.length > 0 && (
				<Table>
					<TableHeader>
						<TableRow>
							{columns.map((column) => (
								<TableHead key={column}>{column}</TableHead>
							))}
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((cells, row) => (
							<TableRow key={row}>
								{cells.map((cell, column) => (
									<TableCell key={column}>{cell}</TableCell>
								))}
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</section>
	);
}
