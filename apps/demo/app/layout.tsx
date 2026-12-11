import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pinecone Supply Co. — BugWitness demo",
  description: "A demo store whose AI assistant files bug reports with BugWitness.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
