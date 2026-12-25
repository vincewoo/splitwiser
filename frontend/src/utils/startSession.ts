/** Keep the tokens a sign-in returned, and open the app as that person. */
export function startSession(
    tokens: { access_token: string; refresh_token: string },
    destination: string
) {
    localStorage.setItem('token', tokens.access_token);
    localStorage.setItem('refreshToken', tokens.refresh_token);
    // Full reload so AuthProvider's mount-time effect rehydrates the user from the freshly-stored token.
    window.location.href = destination;
}
