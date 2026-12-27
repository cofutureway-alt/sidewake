# Changelog of the Sidewake portal

Changes to the whole project are in the [root changelog](../CHANGELOG.md).

## 2.0.0

The project is now called Sidewake and is in English.

### Changed
- New name for the portal, the connector (Sidewake Connector), packages and files.
- Settings are named `SIDEWAKE_*`. The earlier names are still read.
- The default WireGuard interface is `wg-sidewake` and the Compose project is `sidewake`.
- The portal listens on loopback and trusts only a loopback proxy unless configured otherwise.
- The web page and the connector are new. See the [root changelog](../CHANGELOG.md).
- Documentation is rewritten in English.

### Upgrading
- See "Upgrading from an earlier installation" in the [deployment guide](deploy/README.md).
