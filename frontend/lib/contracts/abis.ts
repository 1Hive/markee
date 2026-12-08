// Contract ABIs for Markee platform

export const TopDawgStrategyABI = [
  {
    inputs: [
      { internalType: "address", name: "_revNetTerminal", type: "address" },
      { internalType: "uint256", name: "_revNetProjectId", type: "uint256" },
      { internalType: "string", name: "_instanceName", type: "string" },
      { internalType: "address", name: "_adminAddress", type: "address" },
      { internalType: "uint256", name: "_minimumPrice", type: "uint256" },
      { internalType: "uint256", name: "_maxMessageLength", type: "uint256" },
      { internalType: "uint256", name: "_maxNameLength", type: "uint256" }
    ],
    stateMutability: "nonpayable",
    type: "constructor"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "owner", type: "address" },
      { indexed: false, internalType: "string", name: "message", type: "string" },
      { indexed: false, internalType: "string", name: "name", type: "string" },
      { indexed: false, internalType: "uint256", name: "amount", type: "uint256" }
    ],
    name: "MarkeeCreated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "addedBy", type: "address" },
      { indexed: false, internalType: "uint256", name: "amount", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newMarkeeTotal", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newInstanceTotal", type: "uint256" }
    ],
    name: "FundsAddedToMarkee",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "updatedBy", type: "address" },
      { indexed: false, internalType: "string", name: "newMessage", type: "string" }
    ],
    name: "MessageUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "updatedBy", type: "address" },
      { indexed: false, internalType: "string", name: "newName", type: "string" }
    ],
    name: "NameUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "string", name: "oldName", type: "string" },
      { indexed: false, internalType: "string", name: "newName", type: "string" }
    ],
    name: "InstanceNameUpdated",
    type: "event"
  },
  {
    inputs: [],
    name: "NATIVE_TOKEN",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "instanceName",
    outputs: [{ internalType: "string", name: "", type: "string" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "totalInstanceFunds",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [
      { internalType: "string", name: "_message", type: "string" },
      { internalType: "string", name: "_name", type: "string" }
    ],
    name: "createMarkee",
    outputs: [{ internalType: "address", name: "markeeAddress", type: "address" }],
    stateMutability: "payable",
    type: "function"
  },
  {
    inputs: [{ internalType: "address", name: "_markeeAddress", type: "address" }],
    name: "addFunds",
    outputs: [],
    stateMutability: "payable",
    type: "function"
  },
  {
    inputs: [
      { internalType: "address", name: "_markeeAddress", type: "address" },
      { internalType: "string", name: "_newMessage", type: "string" }
    ],
    name: "updateMessage",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [
      { internalType: "address", name: "_markeeAddress", type: "address" },
      { internalType: "string", name: "_newName", type: "string" }
    ],
    name: "updateName",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "string", name: "_newName", type: "string" }],
    name: "setInstanceName",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [],
    name: "minimumPrice",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "maxMessageLength",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "maxNameLength",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [{ internalType: "address", name: "", type: "address" }],
    name: "isMarkeeUsingThisStrategy",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "view",
    type: "function"
  }
] as const

export const TopDawgPartnerStrategyABI = [
  {
    inputs: [
      { internalType: "address", name: "_revNetTerminal", type: "address" },
      { internalType: "uint256", name: "_revNetProjectId", type: "uint256" },
      { internalType: "string", name: "_instanceName", type: "string" },
      { internalType: "address", name: "_adminAddress", type: "address" },
      { internalType: "address", name: "_beneficiaryAddress", type: "address" },
      { internalType: "uint256", name: "_minimumPrice", type: "uint256" },
      { internalType: "uint256", name: "_maxMessageLength", type: "uint256" },
      { internalType: "uint256", name: "_maxNameLength", type: "uint256" }
    ],
    stateMutability: "nonpayable",
    type: "constructor"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "oldAdmin", type: "address" },
      { indexed: true, internalType: "address", name: "newAdmin", type: "address" }
    ],
    name: "AdminAddressUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "oldBeneficiary", type: "address" },
      { indexed: true, internalType: "address", name: "newBeneficiary", type: "address" }
    ],
    name: "BeneficiaryAddressUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "addedBy", type: "address" },
      { indexed: false, internalType: "uint256", name: "amount", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "beneficiaryAmount", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "revNetAmount", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newMarkeeTotal", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newInstanceTotal", type: "uint256" }
    ],
    name: "FundsAddedToMarkee",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "string", name: "oldName", type: "string" },
      { indexed: false, internalType: "string", name: "newName", type: "string" }
    ],
    name: "InstanceNameUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "owner", type: "address" },
      { indexed: false, internalType: "string", name: "message", type: "string" },
      { indexed: false, internalType: "string", name: "name", type: "string" },
      { indexed: false, internalType: "uint256", name: "amount", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "beneficiaryAmount", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "revNetAmount", type: "uint256" }
    ],
    name: "MarkeeCreated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "uint256", name: "oldLength", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newLength", type: "uint256" }
    ],
    name: "MaxMessageLengthUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "uint256", name: "oldLength", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newLength", type: "uint256" }
    ],
    name: "MaxNameLengthUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "updatedBy", type: "address" },
      { indexed: false, internalType: "string", name: "newMessage", type: "string" }
    ],
    name: "MessageUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "uint256", name: "oldPrice", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newPrice", type: "uint256" }
    ],
    name: "MinimumPriceUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "updatedBy", type: "address" },
      { indexed: false, internalType: "string", name: "newName", type: "string" }
    ],
    name: "NameUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "uint256", name: "oldPercent", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newPercent", type: "uint256" }
    ],
    name: "PercentToBeneficiaryUpdated",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "markeeAddress", type: "address" },
      { indexed: true, internalType: "address", name: "oldStrategy", type: "address" },
      { indexed: true, internalType: "address", name: "newStrategy", type: "address" },
      { indexed: false, internalType: "address", name: "changedBy", type: "address" }
    ],
    name: "PricingStrategyChangedForMarkee",
    type: "event"
  },
  {
    inputs: [],
    name: "BASIS_POINTS_DIVISOR",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "NATIVE_TOKEN",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [{ internalType: "address", name: "_markeeAddress", type: "address" }],
    name: "addFunds",
    outputs: [],
    stateMutability: "payable",
    type: "function"
  },
  {
    inputs: [],
    name: "adminAddress",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "beneficiaryAddress",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [
      { internalType: "address", name: "_markeeAddress", type: "address" },
      { internalType: "address", name: "_newStrategy", type: "address" }
    ],
    name: "changePricingStrategy",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [
      { internalType: "string", name: "_message", type: "string" },
      { internalType: "string", name: "_name", type: "string" }
    ],
    name: "createMarkee",
    outputs: [{ internalType: "address", name: "markeeAddress", type: "address" }],
    stateMutability: "payable",
    type: "function"
  },
  {
    inputs: [],
    name: "instanceName",
    outputs: [{ internalType: "string", name: "", type: "string" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [{ internalType: "address", name: "", type: "address" }],
    name: "isMarkeeUsingThisStrategy",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "maxMessageLength",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "maxNameLength",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "minimumPrice",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "percentToBeneficiary",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "revNetProjectId",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "revNetTerminal",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [{ internalType: "address", name: "_newAdmin", type: "address" }],
    name: "setAdminAddress",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "address", name: "_newBeneficiary", type: "address" }],
    name: "setBeneficiaryAddress",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "string", name: "_newName", type: "string" }],
    name: "setInstanceName",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "uint256", name: "_newMaxLength", type: "uint256" }],
    name: "setMaxMessageLength",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "uint256", name: "_newMaxLength", type: "uint256" }],
    name: "setMaxNameLength",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "uint256", name: "_newMinimumPrice", type: "uint256" }],
    name: "setMinimumPrice",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "uint256", name: "_newPercent", type: "uint256" }],
    name: "setPercentToBeneficiary",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [],
    name: "totalInstanceFunds",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [
      { internalType: "address", name: "_markeeAddress", type: "address" },
      { internalType: "address", name: "_newOwner", type: "address" }
    ],
    name: "transferMarkeeOwnership",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [
      { internalType: "address", name: "_markeeAddress", type: "address" },
      { internalType: "string", name: "_newMessage", type: "string" }
    ],
    name: "updateMessage",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [
      { internalType: "address", name: "_markeeAddress", type: "address" },
      { internalType: "string", name: "_newName", type: "string" }
    ],
    name: "updateName",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  }
] as const

export const MarkeeABI = [
  {
    inputs: [
      { internalType: "address", name: "_owner", type: "address" },
      { internalType: "address", name: "_pricingStrategy", type: "address" },
      { internalType: "string", name: "_initialMessage", type: "string" },
      { internalType: "string", name: "_name", type: "string" },
      { internalType: "uint256", name: "_initialFunds", type: "uint256" }
    ],
    stateMutability: "nonpayable",
    type: "constructor"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "string", name: "newMessage", type: "string" },
      { indexed: true, internalType: "address", name: "changedBy", type: "address" }
    ],
    name: "MessageChanged",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "string", name: "newName", type: "string" },
      { indexed: true, internalType: "address", name: "changedBy", type: "address" }
    ],
    name: "NameChanged",
    type: "event"
  },
  {
    anonymous: false,
    inputs: [
      { indexed: false, internalType: "uint256", name: "amount", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "newTotal", type: "uint256" },
      { indexed: true, internalType: "address", name: "addedBy", type: "address" }
    ],
    name: "FundsAdded",
    type: "event"
  },
  {
    inputs: [],
    name: "message",
    outputs: [{ internalType: "string", name: "", type: "string" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "name",
    outputs: [{ internalType: "string", name: "", type: "string" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "totalFundsAdded",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "owner",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "pricingStrategy",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [{ internalType: "string", name: "_message", type: "string" }],
    name: "setMessage",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "string", name: "_name", type: "string" }],
    name: "setName",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [{ internalType: "uint256", name: "_amount", type: "uint256" }],
    name: "addFunds",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  }
] as const

// v1.1 FixedPriceStrategy — single-markee fixed-price strategy implementing IPricingStrategy.
// Constructor: (markeeImplementation, initialMessage, initialName, beneficiaryAddress, price, maxMessageLength, maxNameLength)
export const FixedPriceStrategyABI = [
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "changedBy", type: "address" },
      { indexed: false, internalType: "string", name: "newMessage", type: "string" },
      { indexed: false, internalType: "string", name: "name", type: "string" },
      { indexed: false, internalType: "uint256", name: "pricePaid", type: "uint256" }
    ],
    name: "MessageChanged",
    type: "event"
  },
  {
    inputs: [
      { internalType: "string", name: "_newMessage", type: "string" },
      { internalType: "string", name: "_name", type: "string" }
    ],
    name: "changeMessage",
    outputs: [],
    stateMutability: "payable",
    type: "function"
  },
  {
    inputs: [
      { internalType: "string", name: "_newMessage", type: "string" },
      { internalType: "string", name: "_name", type: "string" }
    ],
    name: "updateMessage",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function"
  },
  {
    inputs: [],
    name: "markeeAddress",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "price",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "maxMessageLength",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "maxNameLength",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "owner",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "totalFundsRaised",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "beneficiaryAddress",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function"
  },
  {
    inputs: [],
    name: "revNetEnabled",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "view",
    type: "function"
  }
] as const

export const LeaderboardV11ABI = [
  {
    inputs: [{ name: 'limit', type: 'uint256' }],
    name: 'getTopMarkees',
    outputs: [
      { name: 'topAddresses', type: 'address[]' },
      { name: 'topFunds', type: 'uint256[]' },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'leaderboardName',
    outputs: [{ name: '', type: 'string' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'totalLeaderboardFunds',
    outputs: [{ name: 'total', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'markeeCount',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'minimumPrice',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'admin',
    outputs: [{ name: '', type: 'address' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'beneficiaryAddress',
    outputs: [{ name: '', type: 'address' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'percentToBeneficiary',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'revNetEnabled',
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'revNetTerminal',
    outputs: [{ name: '', type: 'address' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'revNetProjectId',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'platformFeeReceiver',
    outputs: [{ name: '', type: 'address' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'percentToPlatformFeeReceiver',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  // Admin write functions
  {
    inputs: [{ internalType: 'address', name: '_newTerminal', type: 'address' }],
    name: 'setRevNetTerminal',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'uint256', name: '_newProjectId', type: 'uint256' }],
    name: 'setRevNetProjectId',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'uint256', name: '_newPercent', type: 'uint256' }],
    name: 'setPercentToBeneficiary',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'bool', name: '_enabled', type: 'bool' }],
    name: 'setRevNetEnabled',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'address', name: '_newReceiver', type: 'address' }],
    name: 'setPlatformFeeReceiver',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'uint256', name: '_newPercent', type: 'uint256' }],
    name: 'setPercentToPlatformFeeReceiver',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'address', name: '_newBeneficiary', type: 'address' }],
    name: 'setBeneficiaryAddress',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ internalType: 'address', name: '_newAdmin', type: 'address' }],
    name: 'setAdmin',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  // Factory pagination (for LeaderboardFactory, included here for convenience)
  {
    inputs: [
      { internalType: 'uint256', name: 'offset', type: 'uint256' },
      { internalType: 'uint256', name: 'limit', type: 'uint256' },
    ],
    name: 'getMarkees',
    outputs: [{ name: 'result', type: 'address[]' }],
    stateMutability: 'view',
    type: 'function',
  },
] as const

export const LeaderboardV14AdminABI = [
  { inputs: [], name: 'VERSION', outputs: [{ name: '', type: 'string' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'admin', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'pendingAdmin', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ name: '_newAdmin', type: 'address' }], name: 'setAdmin', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [], name: 'acceptAdmin', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [], name: 'cancelAdminTransfer', outputs: [], stateMutability: 'nonpayable', type: 'function' },
] as const

// LeaderboardFactory pagination — shared by the per-vertical listing routes
// (openinternet / superfluid / streaming), which each enumerate their factory.
export const LeaderboardFactoryABI = [
  {
    inputs: [
      { name: 'offset', type: 'uint256' },
      { name: 'limit', type: 'uint256' },
    ],
    name: 'getLeaderboards',
    outputs: [{ name: 'result', type: 'address[]' }],
    stateMutability: 'view',
    type: 'function',
  },
] as const

// StreamingLeaderboardFactory: one factory for every vertical, so each board carries its placement as
// a platform tag (name = the listing platform, id = the placement it was created for).
export const StreamingLeaderboardFactoryABI = [
  ...LeaderboardFactoryABI,
  {
    inputs: [{ name: '', type: 'address' }],
    name: 'boardPlatform',
    outputs: [
      { name: 'name', type: 'string' },
      { name: 'id', type: 'string' },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ name: '', type: 'address' }],
    name: 'isFactoryLeaderboard',
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'view',
    type: 'function',
  },
] as const

// Legacy exports for backward compatibility during migration
export const InvestorStrategyABI = TopDawgStrategyABI
export const FixedStrategyABI = FixedPriceStrategyABI

// StreamingLeaderboard (Option B, GDA-refund escrow). Reads are v1.3-compatible
// (getTopMarkees/minimumPrice/totalLeaderboardFunds), but the rate views (effectiveRate,
// aggregateRate, currentLegacyFloor, topRate) are wei/sec, not cumulative funds.
export const StreamingLeaderboardABI = [
  { inputs: [], name: 'VERSION', outputs: [{ name: '', type: 'string' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'leaderboardName', outputs: [{ name: '', type: 'string' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'minimumMonthlyRate', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'minimumPrice', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'maxMessageLength', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'maxNameLength', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'admin', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'beneficiaryAddress', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'markeeCount', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'totalLeaderboardFunds', outputs: [{ name: 'total', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'topMarkee', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
  // Owner edits go through the board (it checks owner and length); Markee.setMessage is board-only.
  { inputs: [{ name: '_markee', type: 'address' }, { name: '_newMessage', type: 'string' }], name: 'updateMessage', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: '_markee', type: 'address' }, { name: '_newName', type: 'string' }], name: 'updateName', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [], name: 'topRate', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'percentToBeneficiary', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'percentToPlatformFeeReceiver', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'revNetEnabled', outputs: [{ name: '', type: 'bool' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ name: 'markee', type: 'address' }], name: 'effectiveRate', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ name: 'markee', type: 'address' }], name: 'currentLegacyFloor', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ name: 'markee', type: 'address' }], name: 'aggregateRate', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ name: '', type: 'address' }], name: 'backerMarkee', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ name: '', type: 'address' }], name: 'backerDeposit', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ name: '', type: 'address' }], name: 'poolOf', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ name: 'backer', type: 'address' }], name: 'pendingSettlement', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
  {
    inputs: [{ name: 'limit', type: 'uint256' }],
    name: 'getTopMarkees',
    outputs: [
      { name: 'topAddresses', type: 'address[]' },
      { name: 'topRates', type: 'uint256[]' },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  { inputs: [{ name: 'message', type: 'string' }, { name: 'name', type: 'string' }], name: 'createMarkee', outputs: [{ name: 'markeeAddress', type: 'address' }], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: 'message', type: 'string' }, { name: 'name', type: 'string' }, { name: 'flowRate', type: 'int96' }], name: 'createMarkeeAndStream', outputs: [{ name: 'markeeAddress', type: 'address' }], stateMutability: 'payable', type: 'function' },
  { inputs: [{ name: 'backer', type: 'address' }, { name: 'amount', type: 'uint256' }], name: 'depositBuffer', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [], name: 'withdrawDeposit', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: 'challenger', type: 'address' }], name: 'claimTop', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: 'backers', type: 'address[]' }], name: 'settle', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: '_newRate', type: 'uint256' }], name: 'setMinimumMonthlyRate', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: '_newBeneficiary', type: 'address' }], name: 'setBeneficiaryAddress', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: '_newAdmin', type: 'address' }], name: 'setAdmin', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: '_newMaxLength', type: 'uint256' }], name: 'setMaxMessageLength', outputs: [], stateMutability: 'nonpayable', type: 'function' },
  { inputs: [{ name: '_newMaxLength', type: 'uint256' }], name: 'setMaxNameLength', outputs: [], stateMutability: 'nonpayable', type: 'function' },
] as const

export const BeneficiaryAddressABI = [
  { inputs: [], name: 'beneficiaryAddress', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
] as const
