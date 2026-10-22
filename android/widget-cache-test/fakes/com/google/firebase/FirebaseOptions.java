package com.google.firebase;

/** Compile-time stand-in for {@code com.google.firebase.FirebaseOptions}. */
public class FirebaseOptions {

    private final String projectId;
    private final String apiKey;

    public FirebaseOptions() {
        this(null, null);
    }

    FirebaseOptions(String projectId, String apiKey) {
        this.projectId = projectId;
        this.apiKey = apiKey;
    }

    public String getProjectId() {
        return projectId;
    }

    public String getApiKey() {
        return apiKey;
    }
}
