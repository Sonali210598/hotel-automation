
import axios from "axios";
import "dotenv/config";

const api = axios.create({
  baseURL: process.env.HOTEL_API_URL,
  headers: {
    Authorization: `Bearer ${process.env.HOTEL_API_KEY}`,
    "Content-Type": "application/json",
  },
  timeout: 10000,
});

let lastEvent = 0;
let bookingsCache = [];
let bookingsFetchedAt = 0;
let lastRoomScan = 0;
let lastArrivalRetry = 0;

const handledMessages = new Set();
const waitingArrivals = new Set();
const processedNotices = new Set();
const pendingNotices = new Map();

const cleaningQueue = [];
const cleaningQueued = new Set();
const cleaningActive = new Set();

const repairQueue = [];
const repairQueued = new Set();
const repairActive = new Set();

const protectedRooms = new Map();
let currentHotelTime = "06:00";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function timeToMinutes(value) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

async function getBookings(force = false) {
  const now = Date.now();

  if (!force && now - bookingsFetchedAt < 20000) {
    return bookingsCache;
  }

  const first = await api.get("/bookings?page=1");
  const bookings = [...(first.data.bookings || [])];

  for (let page = 2; page <= (first.data.pages || 1); page++) {
    await sleep(300);
    const response = await api.get(`/bookings?page=${page}`);
    bookings.push(...(response.data.bookings || []));
  }

  bookingsCache = bookings;
  bookingsFetchedAt = now;

  return bookingsCache;
}

async function getRooms() {
  const response = await api.get("/rooms");
  return response.data.rooms || [];
}

function getPreferences(booking) {
  const comment = (booking.comment || "").toLowerCase();

  const stepFree =
    booking.step_free ||
    /wheelchair|step.?free|mobility|accessible|disabled access/.test(comment);

  let minFloor = 1;
  let maxFloor = 4;

  const minMatch = comment.match(
    /(?:floor|level)\s*(\d+)\s*(?:or higher|or above|\+)/
  );

  const maxMatch = comment.match(
    /(?:nothing|no|not)\s+(?:above|higher than)\s+(?:the\s+)?(?:second|third|first|fourth|\d+)(?:\s+floor)?/i
  );

  if (minMatch) {
    minFloor = Number(minMatch[1]);
  }

  if (maxMatch) {
    const words = {
      first: 1,
      second: 2,
      third: 3,
      fourth: 4,
    };

    const floorWord = maxMatch[0].match(
      /first|second|third|fourth|\d+/i
    )?.[0];

    maxFloor =
      words[floorWord?.toLowerCase()] ||
      Number(floorWord) ||
      4;
  }

  const biggerRoom =
    /bigger bed|larger bed|more space|more people|extra guest|additional person|(?:sister|brother|wife|husband|child|children|friend|parent).{0,35}(?:joining|coming|staying)|(?:joining|coming|staying).{0,35}(?:sister|brother|wife|husband|child|children|friend|parent)/.test(
      comment
    );

  return {
    stepFree,
    minFloor: stepFree ? 1 : minFloor,
    maxFloor,
    biggerRoom,
  };
}

function roomFits(booking, room) {
  const sizes = {
    single: 1,
    double: 2,
    family: 3,
  };

  const preferences = getPreferences(booking);

  let requiredSize = sizes[booking.room_type] || 1;

  if (preferences.biggerRoom) {
    requiredSize = Math.min(requiredSize + 1, 3);
  }

  const availableSize = sizes[room.type] || 0;

  if (availableSize < requiredSize) return false;
  if (preferences.stepFree && room.floor !== 1) return false;
  if (room.floor < preferences.minFloor) return false;
  if (room.floor > preferences.maxFloor) return false;

  const holdUntil = protectedRooms.get(String(room.room));

  if (
    holdUntil != null &&
    timeToMinutes(currentHotelTime) < holdUntil
  ) {
    return false;
  }

  return (
    room.occupied_by == null &&
    room.clean === true &&
    !room.cleaner_inside
  );
}

const assigningBookings = new Set();
const assigningRooms = new Set();

async function assignRoom(bookingId) {
  const id = String(bookingId);

  // Prevent concurrent assignment for the same booking.
  if (assigningBookings.has(id)) {
    return false;
  }

  assigningBookings.add(id);

  try {
    const bookings = await getBookings();
    const booking = bookings.find(
      (b) => String(b.booking_id) === id
    );

    if (!booking) {
      console.log("Booking not available yet:", id);
      return false;
    }

    if (
      booking.status === "checked_out" ||
      booking.status === "cancelled"
    ) {
      waitingArrivals.delete(id);
      return false;
    }

    // Always check live room occupancy before using
    // the potentially stale booking report.
    let rooms = await getRooms();

    const alreadyOccupied = rooms.find(
      (room) => String(room.occupied_by) === id
    );

    if (alreadyOccupied) {
      console.log(
        "ALREADY ASSIGNED - SKIPPING MOVE:",
        id,
        alreadyOccupied.room
      );

      waitingArrivals.delete(id);
      return true;
    }

    const suitable = rooms
      .filter(
        (room) =>
          !assigningRooms.has(String(room.room)) &&
          roomFits(booking, room)
      )
      .sort((a, b) => {
        const sizes = {
          single: 1,
          double: 2,
          family: 3,
        };

        const difference =
          (sizes[a.type] || 0) -
          (sizes[b.type] || 0);

        if (difference !== 0) return difference;

        return a.floor - b.floor;
      });

    if (!suitable.length) {
      console.log("WAITING BOOKING DETAILS:", {
        bookingId: id,
        guest: booking.guest,
        room_type: booking.room_type,
        step_free: booking.step_free,
        comment: booking.comment,
        preferences: getPreferences(booking),
      });

      console.log(
        "ROOM AVAILABILITY:",
        rooms.map((r) => ({
          room: r.room,
          type: r.type,
          floor: r.floor,
          clean: r.clean,
          occupied_by: r.occupied_by,
          cleaner_inside: r.cleaner_inside,
          protected: protectedRooms.has(String(r.room)),
          assigning: assigningRooms.has(String(r.room)),
        }))
      );

      waitingArrivals.add(id);
      console.log("Waiting for suitable room:", id);

      return false;
    }

    const room = suitable[0];
    const roomKey = String(room.room);

    // Lock this room before making the API request.
    assigningRooms.add(roomKey);

    try {
      // Verify that the room is still available.
      rooms = await getRooms();

      const latestRoom = rooms.find(
        (r) => String(r.room) === roomKey
      );

      if (
        !latestRoom ||
        !roomFits(booking, latestRoom)
      ) {
        console.log(
          "ROOM NO LONGER AVAILABLE - RETRY:",
          id,
          roomKey
        );

        waitingArrivals.add(id);
        return false;
      }

      // Check again in case another request assigned this booking.
      const currentRoom = rooms.find(
        (r) => String(r.occupied_by) === id
      );

      if (currentRoom) {
        waitingArrivals.delete(id);
        return true;
      }

      await api.post("/assign", {
        booking_id: id,
        room: latestRoom.room,
      });

      bookingsFetchedAt = 0;
      waitingArrivals.delete(id);

      console.log(
        "ASSIGNED:",
        id,
        "=>",
        latestRoom.room
      );

      return true;
    } catch (error) {
      waitingArrivals.add(id);

      console.log(
        "Assignment failed:",
        id,
        error.response?.data || error.message
      );

      return false;
    } finally {
      assigningRooms.delete(roomKey);
    }
  } catch (error) {
    console.log(
      "ASSIGNMENT ERROR:",
      id,
      error.response?.data || error.message
    );

    return false;
  } finally {
    assigningBookings.delete(id);
  }
}
  
  
function enqueueCleaning(roomNumber) {
  if (
    roomNumber == null ||
    cleaningQueued.has(roomNumber) ||
    cleaningActive.has(roomNumber)
  ) {
    return;
  }

  cleaningQueue.push(roomNumber);
  cleaningQueued.add(roomNumber);
}

async function pumpCleaningQueue() {
  while (cleaningActive.size < 2 && cleaningQueue.length > 0) {
    const roomNumber = cleaningQueue[0];

    try {
      const rooms = await getRooms();

      const room = rooms.find(
        (r) => String(r.room) === String(roomNumber)
      );

      if (!room || room.clean || room.occupied_by != null) {
        cleaningQueue.shift();
        cleaningQueued.delete(roomNumber);
        continue;
      }

      if (room.cleaner_inside) {
        cleaningQueue.shift();
        cleaningQueued.delete(roomNumber);
        cleaningActive.add(roomNumber);
        continue;
      }

      await api.post("/clean", {
        room: roomNumber,
      });

      cleaningQueue.shift();
      cleaningQueued.delete(roomNumber);
      cleaningActive.add(roomNumber);

      console.log("CLEANING STARTED:", roomNumber);
    } catch (error) {
      console.log(
        "Cleaning request failed:",
        roomNumber,
        error.response?.data || error.message
      );

      break;
    }
  }
}

async function scanDirtyRooms() {
  const rooms = await getRooms();

  for (const room of rooms) {
    if (
      !room.clean &&
      room.occupied_by == null &&
      !room.cleaner_inside
    ) {
      enqueueCleaning(room.room);
    }
  }

  await pumpCleaningQueue();
}

function enqueueRepair(roomNumber) {
  if (
    roomNumber == null ||
    repairQueued.has(roomNumber) ||
    repairActive.has(roomNumber)
  ) {
    return;
  }

  repairQueue.push(roomNumber);
  repairQueued.add(roomNumber);
}

async function pumpRepairQueue() {
  while (repairActive.size < 1 && repairQueue.length > 0) {
    const roomNumber = repairQueue[0];

    try {
      await api.post("/repair", {
        room: roomNumber,
      });

      repairQueue.shift();
      repairQueued.delete(roomNumber);
      repairActive.add(roomNumber);

      console.log("REPAIR DISPATCHED:", roomNumber);
    } catch (error) {
      console.log(
        "Repair request failed:",
        roomNumber,
        error.response?.data || error.message
      );

      break;
    }
  }
}

async function handleMessage(event) {
  console.log(
    "MESSAGE DATA:",
    JSON.stringify(event.data, null, 2)
  );

  const data = event.data || {};
  const messageId = data.message_id;
  const bookingId = data.booking_id;
  const originalText = data.text || "";

  if (!messageId || handledMessages.has(messageId)) return;

  const message = originalText.toLowerCase();
  const topics = [];

  if (
    /refund|money back|compensation|money|reembolso|devoluci[oó]n/.test(
      message
    )
  ) {
    topics.push("refund");
  }

  if (
    /broken|not working|damage|leak|bathroom|shower|toilet|tap|water pressure|ducha|grifo|ba[nñ]o|inodoro/.test(
      message
    )
  ) {
    topics.push("room_problem");
  }

  if (
    /noise|loud|noisy|shouting|screaming|neighbours?|next door|music|ruido|gritando|vecinos?/.test(
      message
    )
  ) {
    topics.push("noise");
  }

  if (
    /late|delayed|11pm|midnight|flight|retrasado|vuelo/.test(
      message
    )
  ) {
    topics.push("late_arrival");
  }

  if (/early|check.?in|temprano/.test(message)) {
    topics.push("early_checkin");
  }

  if (
    /lost|missing|forgot|jacket|wallet|phone|left.*behind|perdido|chaqueta/.test(
      message
    )
  ) {
    topics.push("lost_property");
  }

  if (
    /hurt|injury|unsafe|danger|fire|smoke|emergency|threat|burning smell|burning odou?r|socket|sparks|electrical smell|power outlet|shock|incendio|humo|olor a quemado/.test(
      message
    )
  ) {
    topics.push("safety");
  }

  if (
    /what|when|where|can you|will someone|is there|please|could you|how|pueden|puede|por favor/.test(
      message
    )
  ) {
    topics.push("question");
  }

  if (!topics.length) topics.push("question");

  const escalate =
    topics.includes("refund") ||
    topics.includes("safety");

  let reply;

  if (topics.includes("safety")) {
    reply =
      "Thank you for reporting this. We are treating it as urgent and have escalated it to the hotel manager immediately. Please contact reception directly if you need immediate assistance.";
  } else if (topics.includes("refund")) {
    reply =
      "We are sorry to hear about your experience. I have escalated your refund request to the hotel manager for review. The manager will assess the matter and follow up with you.";
  } else if (topics.includes("late_arrival")) {
    reply =
      "Thank you for informing us. We have noted your delayed arrival. Please contact the hotel reception to confirm the late check-in arrangements.";
  } else if (topics.includes("room_problem")) {
    reply =
      "We are sorry about this inconvenience. We have notified the hotel team and requested assistance. Thank you for bringing this to our attention.";
  } else if (topics.includes("noise")) {
    reply =
      "We are sorry that noise is disturbing your stay. We have noted your concern and will ask the hotel team to investigate.";
  } else if (topics.includes("lost_property")) {
    reply =
      "Thank you for letting us know. We have noted the missing item and asked the hotel team to check the lost property records.";
  } else if (topics.includes("early_checkin")) {
    reply =
      "Thank you for your message. We have noted your early check-in request. Please contact reception to confirm availability.";
  } else {
    reply =
      "Thank you for your message. We have received your request and the hotel team will review it and assist you.";
  }

  try {
    await api.post("/reply", {
      message_id: messageId,
      text: reply,
      topics,
      escalate,
    });

    handledMessages.add(messageId);

    console.log(
      "REPLIED:",
      messageId,
      topics,
      "Escalate:",
      escalate
    );

    if (topics.includes("room_problem") && bookingId) {
      const bookings = await getBookings();
      const booking = bookings.find(
        (b) => b.booking_id === bookingId
      );

      if (booking?.room) {
        enqueueRepair(booking.room);
        await pumpRepairQueue();
      } else {
        console.log(
          "Repair needs room lookup:",
          bookingId
        );
      }
    }
  } catch (error) {
    console.log("MESSAGE FAILURE DETAILS:", {
      messageId,
      bookingId,
      status: error.response?.status,
      response: error.response?.data,
      message: error.message,
    });
  }
}


async function handleNotice(event) {
    const noticeId = String(
      event.event_id ?? event.seq ?? `notice-${event.data?.text || ""}`
    );
  
    if (processedNotices.has(noticeId)) return;
  
    pendingNotices.set(noticeId, event);
  
    await processNotice(noticeId, event);
  }
  
  async function processNotice(noticeId, event) {
    const noticeText = event.data?.text || "";
  
    console.log("\n========== HOTEL NOTICE ==========");
    console.log(noticeText);
    console.log("==================================");
  
    // Extract room numbers only after "Room" or "Rooms".
    const roomNumbers = [];
    const roomMatches = noticeText.matchAll(
      /\brooms?\s+(\d{3}(?:\s*(?:,|and|&)\s*\d{3})*)/gi
    );
  
    for (const match of roomMatches) {
      const numbers = match[1].match(/\d{3}/g) || [];
      roomNumbers.push(...numbers);
    }
  
    const uniqueRooms = [...new Set(roomNumbers)];
  
    const deadline = noticeText.match(/\b(\d{1,2}:\d{2})\b/);
  
    const durationMatch = noticeText.match(
      /stay that way for (one|two|three|\d+) hours?/i
    );
  
    const durationWords = {
      one: 60,
      two: 120,
      three: 180,
    };
  
    const duration = durationMatch
      ? durationWords[durationMatch[1].toLowerCase()] ||
        Number(durationMatch[1]) * 60
      : 60;
  
    if (!uniqueRooms.length || !deadline) {
      console.log("Notice needs manual review:", noticeText);
      return false;
    }
  
    const holdUntil = timeToMinutes(deadline[1]) + duration;
  
    // Protect every target room before selecting replacement rooms.
    for (const roomNumber of uniqueRooms) {
      protectedRooms.set(String(roomNumber), holdUntil);
    }
  
    let allReady = true;
  
    try {
      for (const roomNumber of uniqueRooms) {
        let rooms = await getRooms();
  
        let targetRoom = rooms.find(
          (r) => String(r.room) === String(roomNumber)
        );
  
        if (!targetRoom) {
          console.log("Notice room not found:", roomNumber);
          allReady = false;
          continue;
        }
  
        // Move only if the target room is currently occupied.
        if (targetRoom.occupied_by != null) {
          const occupiedBookingId = String(targetRoom.occupied_by);
  
          const bookings = await getBookings(true);
  
          const booking = bookings.find(
            (b) =>
              String(b.booking_id) === occupiedBookingId &&
              b.status === "in_house"
          );
          if (
            booking?.room != null &&
            String(booking.room) !== String(roomNumber)
          ) {
            console.log(
              "NOTICE MOVE SKIPPED: Booking room does not match target room",
              {
                bookingId: booking.booking_id,
                bookingRoom: booking.room,
                targetRoom: roomNumber,
                occupiedBookingId,
              }
            );
          
            allReady = false;
            continue;
          }
  
          if (!booking) {
            console.log(
              "NOTICE: Occupant booking not found:",
              roomNumber,
              occupiedBookingId
            );
  
            allReady = false;
            continue;
          }
  
          // Re-check the room before moving.
          rooms = await getRooms();
  
          targetRoom = rooms.find(
            (r) => String(r.room) === String(roomNumber)
          );
  
          if (!targetRoom || targetRoom.occupied_by == null) {
            console.log("Room already vacated:", roomNumber);
          } else if (
            String(targetRoom.occupied_by) !== occupiedBookingId
          ) {
            console.log(
              "Room occupancy changed; retrying:",
              roomNumber
            );
  
            allReady = false;
            continue;
          } else {
          
const alternatives = rooms
.filter(
  (r) =>
    String(r.room) !== String(roomNumber) &&
    !uniqueRooms.includes(String(r.room)) &&
    roomFits(booking, r)
)
.sort((a, b) => {
  const sizes = {
    single: 1,
    double: 2,
    family: 3,
  };

  const sizeDifference =
    (sizes[a.type] || 0) - (sizes[b.type] || 0);

  if (sizeDifference !== 0) return sizeDifference;

  return a.floor - b.floor;
});

  
            if (!alternatives.length) {
              console.log(
                "NOTICE PENDING: No replacement room for",
                booking.guest,
                booking.booking_id
              );
  
              allReady = false;
              continue;
            }
  
            const replacement = alternatives[0];
  
            try {
              await api.post("/assign", {
                booking_id: booking.booking_id,
                room: replacement.room,
              });
  
              bookingsFetchedAt = 0;
  
              console.log(
                "NOTICE MOVE:",
                booking.booking_id,
                roomNumber,
                "=>",
                replacement.room
              );
            } catch (error) {
              console.log(
                "NOTICE MOVE FAILED:",
                booking.booking_id,
                error.response?.data || error.message
              );
  
              allReady = false;
              continue;
            }
          }
        }
  
        // Verify actual room state after a possible move.
        await sleep(300);
  
        rooms = await getRooms();
  
        targetRoom = rooms.find(
          (r) => String(r.room) === String(roomNumber)
        );
  
        if (!targetRoom || targetRoom.occupied_by != null) {
          console.log("NOTICE: Room still occupied:", roomNumber);
          allReady = false;
          continue;
        }
  
        if (!targetRoom.clean) {
          if (!targetRoom.cleaner_inside) {
            enqueueCleaning(targetRoom.room);
          }
  
          allReady = false;
        }
      }
  
      await pumpCleaningQueue();
  
      // Final verification: every target must be empty and clean.
      const finalRooms = await getRooms();
  
      for (const roomNumber of uniqueRooms) {
        const room = finalRooms.find(
          (r) => String(r.room) === String(roomNumber)
        );
  
        if (
          !room ||
          room.occupied_by != null ||
          room.clean !== true ||
          room.cleaner_inside
        ) {
          allReady = false;
  
          console.log("NOTICE NOT READY:", roomNumber, {
            occupied_by: room?.occupied_by,
            clean: room?.clean,
            cleaner_inside: room?.cleaner_inside,
          });
        }
      }
  
      if (allReady) {
        processedNotices.add(noticeId);
        pendingNotices.delete(noticeId);
  
        console.log(
          "NOTICE COMPLETED:",
          uniqueRooms,
          "Reserved until:",
          holdUntil
        );
  
        return true;
      }
  
      console.log(
        "NOTICE STILL PENDING. Will retry:",
        uniqueRooms
      );
  
      return false;
    } catch (error) {
      console.log(
        "NOTICE PROCESSING FAILED:",
        noticeId,
        error.response?.data || error.message
      );
  
      return false;
    }
  }
  

async function handleEvent(event) {
  console.log("EVENT:", event.type, event.seq);

  const data = event.data || {};

  if (event.type === "guest.checked_out") {
    enqueueCleaning(data.room);
    await pumpCleaningQueue();
    bookingsFetchedAt = 0;
  }

  if (event.type === "guest.arrived") {
    waitingArrivals.add(data.booking_id);
    await assignRoom(data.booking_id);
  }

  if (event.type === "message.received") {
    await handleMessage(event);
  }

  if (event.type === "cleaning.finished") {
    cleaningActive.delete(data.room);

    console.log("CLEANING FINISHED:", data.room);

    await pumpCleaningQueue();
  }

  if (event.type === "repair.finished") {
    repairActive.delete(data.room);

    console.log("REPAIR FINISHED:", data.room);

    await pumpRepairQueue();
  }

  if (event.type === "notice") {
    await handleNotice(event);
  }

  if (
    event.type === "booking.created" ||
    event.type === "booking.changed" ||
    event.type === "booking.cancelled"
  ) {
    bookingsFetchedAt = 0;
  }
}

async function retryWaitingArrivals() {
  if (waitingArrivals.size === 0) return;

  for (const bookingId of [...waitingArrivals]) {
    await assignRoom(bookingId);
    await sleep(300);
  }
}


async function retryPendingNotices() {
    for (const [noticeId, event] of pendingNotices) {
      await processNotice(noticeId, event);
      await sleep(300);
    }
  }
  
async function runHotel() {
  console.log("HOTEL AUTOMATION STARTED");

  while (true) {
    try {
      const status = (await api.get("/status")).data;

      currentHotelTime = status.hotel_time;

      if (status.finished) {
        console.log("HOTEL DAY FINISHED!");
        break;
      }

      const response = await api.get(
        `/events?after=${lastEvent}`
      );

      const events = response.data.events || [];

      for (const event of events) {
        await handleEvent(event);

        if (event.seq != null) {
          lastEvent = Math.max(lastEvent, event.seq);
        }
      }

      if (response.data.next != null) {
        lastEvent = Math.max(
          lastEvent,
          response.data.next
        );
      }

      const now = Date.now();

      if (now - lastArrivalRetry >= 15000) {
        await retryWaitingArrivals();
        lastArrivalRetry = now;
      }
      await retryPendingNotices();

      if (now - lastRoomScan >= 15000) {
        await scanDirtyRooms();
        lastRoomScan = now;
      }

      await pumpRepairQueue();

      console.log(
        "Hotel time:",
        status.hotel_time,
        "| Last event:",
        lastEvent,
        "| Waiting guests:",
        waitingArrivals.size,
        "| Cleaning active:",
        cleaningActive.size,
        "| Cleaning queued:",
        cleaningQueue.length
      );
    } catch (error) {
      console.log(
        "Automation error:",
        error.response?.data || error.message
      );
    }

    await sleep(3000);
  }
}

runHotel();
