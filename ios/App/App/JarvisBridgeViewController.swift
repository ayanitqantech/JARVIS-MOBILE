import UIKit
import WebKit
import Capacitor

@objc(JarvisBridgeViewController)
public class JarvisBridgeViewController: CAPBridgeViewController {
    private let jarvisDarkColor = UIColor(red: 3.0 / 255.0, green: 9.0 / 255.0, blue: 20.0 / 255.0, alpha: 1.0)

    override open func viewDidLoad() {
        super.viewDidLoad()

        view.backgroundColor = jarvisDarkColor
        webView?.isOpaque = false
        webView?.backgroundColor = jarvisDarkColor
        webView?.scrollView.backgroundColor = jarvisDarkColor
        webView?.scrollView.bounces = false
        webView?.scrollView.showsVerticalScrollIndicator = false
        webView?.scrollView.showsHorizontalScrollIndicator = false
    }

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()

        bridge?.registerPluginInstance(SecureKeyStorePlugin())
        bridge?.registerPluginInstance(MediaSaverPlugin())
        bridge?.registerPluginInstance(NativeSpeechPlugin())
        bridge?.registerPluginInstance(AppUpdatePlugin())
        bridge?.registerPluginInstance(GoogleDriveOAuthPlugin())
    }

    override open var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }
}
