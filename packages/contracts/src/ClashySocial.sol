// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {ClashyProfiles} from "./ClashyProfiles.sol";
import {ClashyClans} from "./ClashyClans.sol";

/// @title ClashySocial
/// @notice The public calls board and squad chat on Base. Posts and messages are events (the app and the indexer read
/// the logs), with a sequence number per board and per squad channel; likes are one per wallet per post. Only players
/// with a profile can post, and only squad members can write in their squad's channels. DMs stay off chain on the
/// social server.
contract ClashySocial is ERC2771Context {
    uint256 public constant POST_TEXT = 140;
    uint256 public constant CHAT_TEXT = 120;
    uint8 public constant MAX_CHANNELS = 4;
    uint64 public constant NO_REPLY = type(uint64).max;

    ClashyProfiles public immutable profiles;
    ClashyClans public immutable clans;

    mapping(uint8 => uint64) public boardSeq;
    mapping(uint32 => mapping(uint8 => uint64)) public channelSeq;
    mapping(uint8 => mapping(uint64 => uint32)) public likes;
    mapping(uint8 => mapping(uint64 => mapping(address => bool))) public liked;

    /// kind: 0 text, 1 duel challenge, 2 trade call, 3 sticker; ref: a duel id, a coin index or a sticker id.
    event Posted(uint8 indexed board, uint64 indexed seq, address indexed author, uint8 kind, uint256 ref, uint64 replyTo, string text);
    event Liked(uint8 indexed board, uint64 indexed seq, address indexed by, uint32 likes);
    event Message(uint32 indexed clan, uint8 indexed channel, uint64 indexed seq, address author, uint8 kind, uint256 ref, string text);

    error NoProfile();
    error TooLong();
    error Empty();
    error NoPost();
    error AlreadyLiked();
    error NotMember();
    error BadChannel();

    constructor(address forwarder, ClashyProfiles profiles_, ClashyClans clans_) ERC2771Context(forwarder) {
        profiles = profiles_;
        clans = clans_;
    }

    function post(uint8 board, string calldata text, uint8 kind, uint256 ref, uint64 replyTo) external returns (uint64 seq) {
        address me = _msgSender();
        if (!profiles.hasProfile(me)) revert NoProfile();
        if (bytes(text).length == 0) revert Empty();
        if (bytes(text).length > POST_TEXT) revert TooLong();
        if (replyTo != NO_REPLY && replyTo >= boardSeq[board]) revert NoPost();
        seq = boardSeq[board]++;
        emit Posted(board, seq, me, kind, ref, replyTo, text);
    }

    function like(uint8 board, uint64 seq) external {
        address me = _msgSender();
        if (seq >= boardSeq[board]) revert NoPost();
        if (liked[board][seq][me]) revert AlreadyLiked();
        liked[board][seq][me] = true;
        uint32 n = ++likes[board][seq];
        emit Liked(board, seq, me, n);
    }

    function message(uint32 clan, uint8 channel, string calldata text, uint8 kind, uint256 ref) external returns (uint64 seq) {
        address me = _msgSender();
        if (channel >= MAX_CHANNELS) revert BadChannel();
        if (!clans.isMember(clan, me)) revert NotMember();
        if (bytes(text).length == 0) revert Empty();
        if (bytes(text).length > CHAT_TEXT) revert TooLong();
        seq = channelSeq[clan][channel]++;
        emit Message(clan, channel, seq, me, kind, ref, text);
    }
}
