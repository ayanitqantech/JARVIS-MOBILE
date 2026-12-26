package com.ayanitqantech.jarvis;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureKeyStorePlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        registerPlugin(MediaSaverPlugin.class);
        registerPlugin(JarvisGoogleAuthPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
