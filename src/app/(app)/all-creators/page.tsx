import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { isClient } from "@/lib/rbac";
import AllCreatorsClient from "./all-creators-client";

// TBM Creator Database. Data comes from the external Creator API through
// the server proxy at /api/creators (the API key never reaches the browser).
export default async function AllCreatorsPage() {
  const user = await currentUser();
  if (!user) redirect("/login");
  if (isClient(user.role)) redirect("/dashboard");

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <AllCreatorsClient />
    </div>
  );
}
