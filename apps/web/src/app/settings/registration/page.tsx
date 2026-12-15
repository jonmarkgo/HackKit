import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import RegistrationFormSettings from "@/components/settings/RegistrationForm/RegisterFormSettings";
import { getHackerData, getUser } from "db/functions";
import { syncUser } from "@/lib/mlh/service";

export default async function Page() {
	const { userId } = await auth();
	if (!userId) return redirect("/sign-in");
	await syncUser(userId); // so the form opens with current MLH values
	const user = await getUser(userId);
	if (!user) return redirect("/sign-in");
	const hackerData = await getHackerData(userId);
	if (!hackerData) return redirect("/sign-in");

	return <RegistrationFormSettings user={user} data={hackerData} />;
}
