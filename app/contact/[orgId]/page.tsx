import { notFound } from "next/navigation";
import { contactForm } from "@/lib/contact-form";
import { HttpError } from "@/lib/api";
import { ContactUs } from "./form";

export const metadata = { title: "Contact us", robots: { index: false } };
export const dynamic = "force-dynamic";

/** The form a company puts on its own website in an <iframe>. */
export default async function Page({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const form = await contactForm(orgId).catch((e) => { if (e instanceof HttpError) notFound(); throw e; });
  return <ContactUs orgId={form.id} types={form.types} />;
}
