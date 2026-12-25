package com.xcweb.security;

public record AuthPrincipal(
        Long userId,
        String username,
        String nickname,
        String email,
        String guestId,
        String fingerprintHash,
        String role,
        long expiresAt
) {
    public AuthPrincipal(
            Long userId,
            String username,
            String email,
            String guestId,
            String fingerprintHash,
            String role,
            long expiresAt
    ) {
        this(userId, username, username, email, guestId, fingerprintHash, role, expiresAt);
    }

    public String effectiveNickname() {
        return (nickname != null && !nickname.isBlank()) ? nickname : username;
    }

    public boolean isGuest() {
        return "guest".equalsIgnoreCase(role);
    }

    public String quotaIdentifier() {
        if (isGuest()) {
            return "guest:" + guestId;
        }
        return "user:" + userId;
    }
}
