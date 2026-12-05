// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IPQVerifier} from "./interfaces/IPQVerifier.sol";

/// @title PQAuthorizer
/// @notice Shared registry of post-quantum keys and verifier of post-quantum authorizations.
/// @dev Each subject has a Falcon-512 primary key and an ML-DSA-44 backup key.
///
///      - The primary key signs authorizations. Each one consumes the subject's sequential nonce.
///        The signed digest binds the chain, this contract, the calling consumer contract, the
///        subject, the action and the nonce. That makes signatures replay-safe across chains,
///        across consumers and across subjects, and stops a third party from burning a nonce
///        with a signature meant for another consumer.
///      - The backup key is committed to only by the code hash of the SSTORE2 contract that would
///        hold its expanded form. The expanded key is deployed only if recovery is used.
///      - Recovery needs a backup signature and a timelock. The primary key can cancel a pending
///        recovery during the timelock. There is no ECDSA owner and no admin.
///
///      Both keys are lattice-based. The backup protects against loss or compromise of the
///      primary key, not against a break in lattice cryptography. See SECURITY.md.
contract PQAuthorizer {
    /// @notice Domain tag bound into every authorization digest.
    bytes32 public constant DOMAIN_TAG = keccak256("pqm.PQAuthorizer.v1");
    /// @notice Action type tag for registration (proof of possession).
    bytes32 public constant REGISTER_TAG = keccak256("pqm.register");
    /// @notice Action type tag for replacing the primary key.
    bytes32 public constant ROTATE_KEY_TAG = keccak256("pqm.rotateKey");
    /// @notice Action type tag for replacing the backup key commitment.
    bytes32 public constant ROTATE_BACKUP_TAG = keccak256("pqm.rotateBackup");
    /// @notice Action type tag for a recovery signed by the backup key.
    bytes32 public constant RECOVER_TAG = keccak256("pqm.recover");
    /// @notice Action type tag for cancelling a pending recovery.
    bytes32 public constant CANCEL_RECOVERY_TAG = keccak256("pqm.cancelRecovery");

    /// @notice Length of a Falcon-512 signature in the ZKNOX ERC-7913 encoding (salt || s2).
    uint256 public constant FALCON_SIGNATURE_LENGTH = 40 + 32 * 32;
    /// @notice Length of an ML-DSA-44 signature.
    uint256 public constant MLDSA_SIGNATURE_LENGTH = 2420;

    /// @notice Falcon-512 verifier (ZKNOX_falcon).
    IPQVerifier public immutable FALCON_VERIFIER;
    /// @notice ML-DSA-44 verifier (ZKNOX_dilithium).
    IPQVerifier public immutable MLDSA_VERIFIER;
    /// @notice Delay between starting and finalizing a recovery, in seconds.
    uint256 public immutable RECOVERY_DELAY;
    /// @notice Upper bound on `RECOVERY_DELAY`, which keeps timestamps within `uint64`.
    uint256 public constant MAX_RECOVERY_DELAY = 365 days;

    /// @notice A registered subject.
    /// @param falconKey SSTORE2 pointer of the primary key, created by `FALCON_VERIFIER.setKey`.
    /// @param nonce Next nonce for primary-key authorizations.
    /// @param recoveryNonce Next nonce for backup-key recoveries.
    /// @param backupKeyCodeHash Code hash of the SSTORE2 pointer holding the expanded backup key.
    struct Subject {
        address falconKey;
        uint64 nonce;
        uint64 recoveryNonce;
        bytes32 backupKeyCodeHash;
    }

    /// @notice A recovery waiting for its timelock.
    /// @param newFalconKeyHash `keccak256` of the new primary key encoding.
    /// @param newBackupKeyCodeHash Code hash of the new backup key pointer.
    /// @param executableAt Earliest timestamp at which the recovery can be finalized.
    /// @param recoveryNonce Recovery nonce the backup key signed.
    struct PendingRecovery {
        bytes32 newFalconKeyHash;
        bytes32 newBackupKeyCodeHash;
        uint64 executableAt;
        uint64 recoveryNonce;
    }

    mapping(bytes32 subjectId => Subject) private _subjects;
    mapping(bytes32 subjectId => PendingRecovery) private _pendingRecoveries;

    /// @notice A subject was registered.
    event SubjectRegistered(
        bytes32 indexed subjectId,
        address falconKey,
        bytes32 falconKeyHash,
        bytes32 backupKeyCodeHash
    );
    /// @notice An authorization was verified and its nonce consumed.
    event Authorized(
        bytes32 indexed subjectId,
        address indexed consumer,
        bytes32 indexed actionHash,
        uint256 nonce
    );
    /// @notice The primary key was replaced by a signature of the previous primary key.
    event KeyRotated(bytes32 indexed subjectId, address falconKey, bytes32 falconKeyHash);
    /// @notice The backup key commitment was replaced.
    event BackupRotated(bytes32 indexed subjectId, bytes32 backupKeyCodeHash);
    /// @notice A recovery signed by the backup key was started.
    event RecoveryInitiated(
        bytes32 indexed subjectId,
        uint256 recoveryNonce,
        bytes32 newFalconKeyHash,
        bytes32 newBackupKeyCodeHash,
        uint256 executableAt
    );
    /// @notice The primary key cancelled a pending recovery.
    event RecoveryCancelled(bytes32 indexed subjectId, uint256 recoveryNonce);
    /// @notice A recovery was finalized and the keys replaced.
    event RecoveryFinalized(
        bytes32 indexed subjectId,
        address falconKey,
        bytes32 falconKeyHash,
        bytes32 backupKeyCodeHash
    );

    /// @notice A constructor argument is the zero address.
    error ZeroAddress();
    /// @notice The recovery delay exceeds `MAX_RECOVERY_DELAY`.
    error RecoveryDelayTooLong(uint256 delay);
    /// @notice The backup key commitment is zero.
    error ZeroBackupKey();
    /// @notice The subject is already registered.
    error SubjectExists(bytes32 subjectId);
    /// @notice The subject is not registered.
    error UnknownSubject(bytes32 subjectId);
    /// @notice The nonce is not the subject's current nonce.
    error InvalidNonce(bytes32 subjectId, uint256 expected, uint256 provided);
    /// @notice The signature has the wrong length for its scheme.
    error InvalidSignatureLength(uint256 expected, uint256 provided);
    /// @notice The signature does not verify.
    error InvalidSignature();
    /// @notice The verifier did not return a valid key pointer.
    error InvalidKey();
    /// @notice The supplied backup key pointer does not match the subject's commitment.
    error BackupKeyMismatch(bytes32 expected, bytes32 provided);
    /// @notice The subject has no pending recovery.
    error NoPendingRecovery(bytes32 subjectId);
    /// @notice The recovery timelock has not expired.
    error RecoveryNotReady(uint256 executableAt);
    /// @notice The supplied key does not match the committed key hash.
    error KeyHashMismatch(bytes32 expected, bytes32 provided);

    /// @param falconVerifier ZKNOX Falcon-512 verifier.
    /// @param mldsaVerifier ZKNOX ML-DSA-44 verifier.
    /// @param recoveryDelay Recovery timelock in seconds, at most `MAX_RECOVERY_DELAY`.
    constructor(IPQVerifier falconVerifier, IPQVerifier mldsaVerifier, uint256 recoveryDelay) {
        if (address(falconVerifier) == address(0) || address(mldsaVerifier) == address(0)) {
            revert ZeroAddress();
        }
        if (recoveryDelay > MAX_RECOVERY_DELAY) revert RecoveryDelayTooLong(recoveryDelay);
        FALCON_VERIFIER = falconVerifier;
        MLDSA_VERIFIER = mldsaVerifier;
        RECOVERY_DELAY = recoveryDelay;
    }

    // ---------------------------------------------------------------------------------------
    // Registration and authorization
    // ---------------------------------------------------------------------------------------

    /// @notice Registers a subject with a Falcon-512 primary key and an ML-DSA-44 backup key.
    /// @dev The subject ID is `keccak256(abi.encode(keccak256(falconKey), backupKeyCodeHash))`.
    ///      `signature` is a proof of possession: the Falcon key's signature over the register
    ///      action with this contract as consumer and nonce 0. Registration consumes nonce 0.
    /// @param falconKey Falcon public key in the ZKNOX `setKey` encoding (`abi.encode(uint256[])`).
    /// @param backupKeyCodeHash Code hash of the SSTORE2 pointer of the expanded ML-DSA-44 key.
    /// @param signature Falcon signature (ZKNOX ERC-7913 encoding) proving possession.
    /// @return subjectId The new subject's ID.
    function register(bytes calldata falconKey, bytes32 backupKeyCodeHash, bytes calldata signature)
        external
        returns (bytes32 subjectId)
    {
        if (backupKeyCodeHash == bytes32(0)) revert ZeroBackupKey();
        bytes32 falconKeyHash = keccak256(falconKey);
        subjectId = keccak256(abi.encode(falconKeyHash, backupKeyCodeHash));
        if (_subjects[subjectId].falconKey != address(0)) revert SubjectExists(subjectId);

        address pointer = _storeFalconKey(falconKey);
        bytes32 actionHash = keccak256(abi.encode(REGISTER_TAG, falconKeyHash, backupKeyCodeHash));
        _verifyFalcon(pointer, _digest(address(this), subjectId, actionHash, 0), signature);

        _subjects[subjectId] = Subject({
            falconKey: pointer, nonce: 1, recoveryNonce: 0, backupKeyCodeHash: backupKeyCodeHash
        });
        // forge-lint: disable-next-line(reentrancy-events)
        emit SubjectRegistered(subjectId, pointer, falconKeyHash, backupKeyCodeHash); // only call: immutable verifier
    }

    /// @notice Verifies the subject's Falcon signature over `actionHash` and consumes `nonce`.
    /// @dev The caller (`msg.sender`) is the consumer bound into the digest, so a signature is
    ///      only usable by the contract it was made for. Reverts if anything does not verify.
    /// @param subjectId Subject whose primary key signed.
    /// @param actionHash Consumer-defined hash of the action being authorized.
    /// @param nonce The subject's current nonce.
    /// @param signature Falcon signature (ZKNOX ERC-7913 encoding) over the digest.
    function authorize(
        bytes32 subjectId,
        bytes32 actionHash,
        uint256 nonce,
        bytes calldata signature
    ) external {
        _consume(subjectId, msg.sender, actionHash, nonce, signature);
        emit Authorized(subjectId, msg.sender, actionHash, nonce);
    }

    // ---------------------------------------------------------------------------------------
    // Rotation
    // ---------------------------------------------------------------------------------------

    /// @notice Replaces the primary key, authorized by the current primary key.
    /// @param subjectId Subject to update.
    /// @param newFalconKey New Falcon public key in the ZKNOX `setKey` encoding.
    /// @param nonce The subject's current nonce.
    /// @param signature Current primary key's signature over the rotate-key action.
    function rotateKey(
        bytes32 subjectId,
        bytes calldata newFalconKey,
        uint256 nonce,
        bytes calldata signature
    ) external {
        bytes32 newKeyHash = keccak256(newFalconKey);
        bytes32 actionHash = keccak256(abi.encode(ROTATE_KEY_TAG, newKeyHash));
        _consume(subjectId, address(this), actionHash, nonce, signature);

        address pointer = _storeFalconKey(newFalconKey);
        _subjects[subjectId].falconKey = pointer;
        // forge-lint: disable-next-line(reentrancy-events)
        emit KeyRotated(subjectId, pointer, newKeyHash); // only call: immutable verifier
    }

    /// @notice Replaces the backup key commitment, authorized by the primary key.
    /// @dev The primary key is authoritative while it is held: it can already authorize any
    ///      action, and it can cancel recoveries.
    /// @param subjectId Subject to update.
    /// @param newBackupKeyCodeHash Code hash of the new expanded ML-DSA-44 key pointer.
    /// @param nonce The subject's current nonce.
    /// @param signature Primary key's signature over the rotate-backup action.
    function rotateBackup(
        bytes32 subjectId,
        bytes32 newBackupKeyCodeHash,
        uint256 nonce,
        bytes calldata signature
    ) external {
        if (newBackupKeyCodeHash == bytes32(0)) revert ZeroBackupKey();
        bytes32 actionHash = keccak256(abi.encode(ROTATE_BACKUP_TAG, newBackupKeyCodeHash));
        _consume(subjectId, address(this), actionHash, nonce, signature);

        _subjects[subjectId].backupKeyCodeHash = newBackupKeyCodeHash;
        emit BackupRotated(subjectId, newBackupKeyCodeHash);
    }

    // ---------------------------------------------------------------------------------------
    // Recovery
    // ---------------------------------------------------------------------------------------

    /// @notice Starts a recovery signed by the ML-DSA-44 backup key.
    /// @dev The expanded backup key must already be stored with `MLDSA_VERIFIER.setKey`, and its
    ///      pointer's code hash must equal the subject's commitment. A newer recovery replaces a
    ///      pending one. The digest uses the separate recovery nonce, so the primary key cannot
    ///      invalidate a backup signature by advancing the authorization nonce.
    /// @param subjectId Subject to recover.
    /// @param newFalconKeyHash `keccak256` of the new primary key encoding.
    /// @param newBackupKeyCodeHash Code hash of the new backup key pointer.
    /// @param backupKeyPointer SSTORE2 pointer holding the current expanded backup key.
    /// @param signature ML-DSA-44 signature over the recover action.
    function initiateRecovery(
        bytes32 subjectId,
        bytes32 newFalconKeyHash,
        bytes32 newBackupKeyCodeHash,
        address backupKeyPointer,
        bytes calldata signature
    ) external {
        Subject storage subject = _requireSubject(subjectId);
        if (newBackupKeyCodeHash == bytes32(0)) revert ZeroBackupKey();
        bytes32 committed = subject.backupKeyCodeHash;
        bytes32 provided = backupKeyPointer.codehash;
        if (provided != committed) revert BackupKeyMismatch(committed, provided);

        uint64 recoveryNonce = subject.recoveryNonce;
        bytes32 actionHash =
            keccak256(abi.encode(RECOVER_TAG, newFalconKeyHash, newBackupKeyCodeHash));
        bytes32 digest = _digest(address(this), subjectId, actionHash, recoveryNonce);
        if (signature.length != MLDSA_SIGNATURE_LENGTH) {
            revert InvalidSignatureLength(MLDSA_SIGNATURE_LENGTH, signature.length);
        }
        _checkVerifier(MLDSA_VERIFIER, backupKeyPointer, digest, signature);

        subject.recoveryNonce = recoveryNonce + 1;
        uint256 executableAt = block.timestamp + RECOVERY_DELAY;
        _pendingRecoveries[subjectId] = PendingRecovery({
            newFalconKeyHash: newFalconKeyHash,
            newBackupKeyCodeHash: newBackupKeyCodeHash,
            // forge-lint: disable-next-line(unsafe-typecast)
            executableAt: uint64(executableAt), // timestamp + at most 365 days fits in uint64
            recoveryNonce: recoveryNonce
        });
        emit RecoveryInitiated(
            subjectId, recoveryNonce, newFalconKeyHash, newBackupKeyCodeHash, executableAt
        );
    }

    /// @notice Cancels the pending recovery, authorized by the primary key.
    /// @param subjectId Subject whose recovery is cancelled.
    /// @param nonce The subject's current nonce.
    /// @param signature Primary key's signature over the cancel-recovery action.
    function cancelRecovery(bytes32 subjectId, uint256 nonce, bytes calldata signature) external {
        PendingRecovery storage pending = _pendingRecoveries[subjectId];
        if (pending.executableAt == 0) revert NoPendingRecovery(subjectId);
        uint64 recoveryNonce = pending.recoveryNonce;
        bytes32 actionHash = keccak256(abi.encode(CANCEL_RECOVERY_TAG, uint256(recoveryNonce)));
        _consume(subjectId, address(this), actionHash, nonce, signature);

        delete _pendingRecoveries[subjectId];
        emit RecoveryCancelled(subjectId, recoveryNonce);
    }

    /// @notice Finalizes a recovery after its timelock. Anyone can call it.
    /// @param subjectId Subject being recovered.
    /// @param newFalconKey New primary key encoding; must hash to the committed value.
    function finalizeRecovery(bytes32 subjectId, bytes calldata newFalconKey) external {
        PendingRecovery memory pending = _pendingRecoveries[subjectId];
        if (pending.executableAt == 0) revert NoPendingRecovery(subjectId);
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < pending.executableAt) revert RecoveryNotReady(pending.executableAt); // intended timelock
        bytes32 newKeyHash = keccak256(newFalconKey);
        if (newKeyHash != pending.newFalconKeyHash) {
            revert KeyHashMismatch(pending.newFalconKeyHash, newKeyHash);
        }

        delete _pendingRecoveries[subjectId];
        address pointer = _storeFalconKey(newFalconKey);
        Subject storage subject = _subjects[subjectId];
        subject.falconKey = pointer;
        subject.backupKeyCodeHash = pending.newBackupKeyCodeHash;
        // forge-lint: disable-next-line(reentrancy-events)
        emit RecoveryFinalized(subjectId, pointer, newKeyHash, pending.newBackupKeyCodeHash); // only call: immutable verifier
    }

    // ---------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------

    /// @notice Returns a subject's state. `falconKey` is zero for an unknown subject.
    /// @param subjectId Subject to read.
    /// @return The subject record.
    function getSubject(bytes32 subjectId) external view returns (Subject memory) {
        return _subjects[subjectId];
    }

    /// @notice Returns a subject's pending recovery. `executableAt` is zero if there is none.
    /// @param subjectId Subject to read.
    /// @return The pending recovery record.
    function getPendingRecovery(bytes32 subjectId) external view returns (PendingRecovery memory) {
        return _pendingRecoveries[subjectId];
    }

    /// @notice Computes the digest a subject signs for `consumer`.
    /// @param consumer Contract that will call `authorize` (or this contract for its own actions).
    /// @param subjectId Subject that signs.
    /// @param actionHash Hash of the action.
    /// @param nonce Nonce to sign.
    /// @return The 32-byte digest.
    function authorizationDigest(
        address consumer,
        bytes32 subjectId,
        bytes32 actionHash,
        uint256 nonce
    ) external view returns (bytes32) {
        return _digest(consumer, subjectId, actionHash, nonce);
    }

    // ---------------------------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------------------------

    function _consume(
        bytes32 subjectId,
        address consumer,
        bytes32 actionHash,
        uint256 nonce,
        bytes calldata signature
    ) private {
        Subject storage subject = _requireSubject(subjectId);
        uint64 expected = subject.nonce;
        if (nonce != expected) revert InvalidNonce(subjectId, expected, nonce);
        subject.nonce = expected + 1;
        _verifyFalcon(subject.falconKey, _digest(consumer, subjectId, actionHash, nonce), signature);
    }

    function _requireSubject(bytes32 subjectId) private view returns (Subject storage subject) {
        subject = _subjects[subjectId];
        if (subject.falconKey == address(0)) revert UnknownSubject(subjectId);
    }

    function _digest(address consumer, bytes32 subjectId, bytes32 actionHash, uint256 nonce)
        private
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                DOMAIN_TAG, block.chainid, address(this), consumer, subjectId, actionHash, nonce
            )
        );
    }

    function _verifyFalcon(address key, bytes32 digest, bytes calldata signature) private view {
        if (signature.length != FALCON_SIGNATURE_LENGTH) {
            revert InvalidSignatureLength(FALCON_SIGNATURE_LENGTH, signature.length);
        }
        _checkVerifier(FALCON_VERIFIER, key, digest, signature);
    }

    /// @dev Normalizes every verifier failure (wrong magic value or revert) to `InvalidSignature`.
    function _checkVerifier(
        IPQVerifier verifier,
        address key,
        bytes32 digest,
        bytes calldata signature
    ) private view {
        try verifier.verify(abi.encodePacked(key), digest, signature) returns (bytes4 magic) {
            if (magic != IPQVerifier.verify.selector) revert InvalidSignature();
        } catch {
            revert InvalidSignature();
        }
    }

    function _storeFalconKey(bytes calldata falconKey) private returns (address pointer) {
        bytes memory result;
        // The verifier is immutable and trusted; callers write state after it returns.
        // forge-lint: disable-next-line(reentrancy-no-eth)
        try FALCON_VERIFIER.setKey(falconKey) returns (bytes memory r) {
            result = r;
        } catch {
            revert InvalidKey();
        }
        if (result.length != 20) revert InvalidKey();
        // forge-lint: disable-next-line(unsafe-typecast)
        pointer = address(bytes20(result)); // exactly 20 bytes, checked above
    }
}
