import NextAuth, { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import GitHubProvider from "next-auth/providers/github";
import { exchangeOAuthIdentity } from "./oauth-exchange";

const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_ID!,
      clientSecret: process.env.GOOGLE_SECRET!,
    }),
    GitHubProvider({
      clientId: process.env.GITHUB_ID!,
      clientSecret: process.env.GITHUB_SECRET!,
    }),
  ],

  logger: {
    error(code) { console.error("NextAuth error", { code }); },
    warn(code) { console.warn("NextAuth warning", { code }); },
    debug() {},
  },
  callbacks: {
    async signIn({ user, account, profile }) {
      try {
        if (!account) return false;
        (user as { backendToken?: string }).backendToken = await exchangeOAuthIdentity(account, profile, user);
        return true;
      } catch {
        console.warn("OAuth sign-in could not be completed");
        return "/sign-in?error=OAuthSignIn";
      }
    },

    async jwt({ token, user }) {
      // On first sign-in, user object is available — store the backend token in the JWT
      if (user && (user as { backendToken?: string }).backendToken) {
        token.backendToken = (user as { backendToken?: string }).backendToken;
      }
      return token;
    },


  },
};

const handler = NextAuth(authOptions);

export { handler as GET, handler as POST };
