# Hotel Management Automation

An AI-assisted hotel operations automation system built with **Node.js and JavaScript**. This project integrates with a hotel management API to automate daily hotel operations, including room assignments, guest communication, cleaning management, maintenance requests, and hotel notices.

## 🚀 Features

### 1. Room Management
- Automatically assigns available rooms to arriving guests.
- Checks room type and guest requirements.
- Supports accessibility requirements such as wheelchair access and step-free rooms.
- Considers guest preferences and room availability.
- Avoids unnecessary guest room changes.

### 2. Guest Message Management
- Processes incoming guest messages.
- Identifies message categories such as:
  - Refund requests
  - Room problems
  - Safety concerns
  - Noise complaints
  - Lost property
  - Early check-in
  - Late arrival
  - General questions
- Generates appropriate responses.
- Escalates refund requests and safety-related issues to management.

### 3. Cleaning Management
- Tracks rooms that require cleaning after checkout.
- Maintains a cleaning queue.
- Assigns cleaning tasks while respecting cleaner availability.
- Prevents cleaning of occupied rooms.
- Tracks cleaning completion events.

### 4. Maintenance & Repair Management
- Identifies maintenance requests from guest messages.
- Dispatches repair tasks for reported room problems.
- Maintains a repair queue.
- Handles API failures and retries pending operations.

### 5. Hotel Notice Management
- Monitors incoming hotel notices.
- Identifies rooms that must be available for inspections or other requirements.
- Handles guest relocation when necessary.
- Arranges cleaning and protects required rooms until the specified deadline.

## 🛠️ Tech Stack

- **Runtime:** Node.js
- **Language:** JavaScript (ES Modules)
- **HTTP Client:** Axios
- **Environment Configuration:** dotenv
- **API Integration:** REST API
- **Version Control:** Git & GitHub

## 📁 Project Structure

```text
hotel-automation/
│
├── src/
│   └── index.js
│
├── .env
├── .gitignore
├── package.json
├── package-lock.json
└── README.md
```

## ⚙️ Installation & Setup

### Prerequisites
- Node.js
- npm

### 1. Clone the repository

```bash
git clone https://github.com/Sonali210598/hotel-automation.git
```

### 2. Navigate to the project

```bash
cd hotel-automation
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure environment variables

Create a `.env` file in the project root:

```env
HOTEL_API_URL=https://ai-interview.azzurrohotels.com/api/hotel/v1
HOTEL_API_KEY=your_api_key_here
```

Replace `your_api_key_here` with your authorized API key.

**Important:** Never commit your `.env` file or expose API credentials publicly.

### 5. Run the application

```bash
node src/index.js
```

## 🔗 API Integration

The application communicates with the hotel management REST API.

Main operations include:

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/status` | Check hotel system status |
| GET | `/rooms` | Retrieve room information |
| GET | `/bookings` | Retrieve booking information |
| GET | `/events` | Monitor hotel events |
| POST | `/assign` | Assign a room |
| POST | `/clean` | Dispatch cleaning |
| POST | `/repair` | Dispatch maintenance |
| POST | `/reply` | Respond to guest messages |

## 🧠 Automation Approach

The application follows an event-driven automation approach:

1. Fetches hotel events and operational data.
2. Processes new events based on their type.
3. Applies business rules for room assignments and guest requirements.
4. Queues cleaning and repair operations.
5. Processes guest messages and determines escalation requirements.
6. Handles hotel notices and deadline-based room requirements.
7. Continues monitoring for new events and pending operations.

The implementation also includes duplicate-message protection, queue management, API error handling, and retry mechanisms.

## 🔐 Security

- API credentials are stored in environment variables.
- `.env` is excluded from Git using `.gitignore`.
- No API keys or private credentials should be committed to the repository.

## 🎯 Project Objective

The main objective is to reduce manual hotel operations, improve guest experience, ensure timely maintenance and cleaning, and help hotel staff manage daily activities through automated business rules and API integrations.

---

**Developed as a Full-Stack Developer practical assessment project.**