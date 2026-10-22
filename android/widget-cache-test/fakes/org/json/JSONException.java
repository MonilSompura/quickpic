package org.json;

/** Compile-time stand-in for {@code org.json.JSONException}. */
public class JSONException extends Exception {

    private static final long serialVersionUID = 1L;

    public JSONException(String message) {
        super(message);
    }
}
