"use client";
import { useAuth } from "./auth";
import { Ja } from "./Ja";

/**
 * The line under the tagline on the home page (W17). Signed out: the free preview and where purchases go.
 * Signed in: the way back to what they own (the library), instead of the same sign-in wording.
 */
export function HomeIntro() {
  const { ready, signedIn } = useAuth();
  if (ready && signedIn) {
    return (
      <div className="home-intro">
        <p className="sub"><Ja>キャストの声で過ごす、10分以内のひととき。購入した作品は、ライブラリからいつでも続きを聴けます。</Ja></p>
        <a className="btn ghost small" href="/library">ライブラリへ</a>
      </div>
    );
  }
  return (
    <div className="home-intro">
      <p className="sub"><Ja>キャストの声で過ごす、10分以内のひととき。まずは無料の試聴からどうぞ。購入した作品は、ログインしたアカウントのライブラリでいつでも聴けます。</Ja></p>
    </div>
  );
}
